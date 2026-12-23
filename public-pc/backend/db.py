import json
from collections import OrderedDict
from threading import RLock
import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from fastapi import HTTPException
from datetime import datetime
from time import perf_counter
from uuid import uuid4


from .core.risk_engine import overview, scan
from .schemas import Rules

public_demo = ContextVar("public_demo", default=False)
DB = ":memory:"
_memory = sqlite3.connect(DB, check_same_thread=False, isolation_level=None)
_memory.row_factory = sqlite3.Row
_memory.execute("PRAGMA temp_store=MEMORY")
_tx = RLock()
_base = 0

def now():
    return datetime.now().isoformat(" ", "seconds")


def elapsed(start):
    return round((perf_counter() - start) * 1000)


@contextmanager
def connect(write=False, *, query_audit_only=False):
    """Query logs are read directly. They do not change the business snapshot."""
    global _base
    with _tx:
        c=_memory
        _base=c.total_changes
        c.execute("BEGIN")
        try:
            yield c
            if c.total_changes != _base:
                if not query_audit_only:
                    put(c,"data_version",uuid4().hex)
                c.execute("DELETE FROM audit_logs WHERE log_id<=(SELECT MAX(log_id)-500 FROM audit_logs)")
            c.commit()
        except BaseException:
            c.rollback()
            raise

def init():
    with connect(True) as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS details (alert_id TEXT PRIMARY KEY, payload TEXT, advice TEXT);
        CREATE TABLE IF NOT EXISTS states (alert_id TEXT PRIMARY KEY, status TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS visits (
          seq INTEGER PRIMARY KEY, batch TEXT NOT NULL, task TEXT NOT NULL,
          outcome TEXT NOT NULL, strategy TEXT NOT NULL, amount INTEGER NOT NULL,
          next_date TEXT NOT NULL, channel TEXT NOT NULL, created_at TEXT NOT NULL,
          score INTEGER NOT NULL, segment TEXT NOT NULL, alert_id TEXT NOT NULL, before_due INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_visits ON visits(batch,task,seq);
        CREATE TABLE IF NOT EXISTS notifications (
          notification_id INTEGER PRIMARY KEY, alert_id TEXT, stage TEXT, channel TEXT,
          recipient_role TEXT, recipient_masked TEXT, content TEXT, status TEXT, created_at TEXT,
          UNIQUE(alert_id,stage,channel,recipient_role));
        CREATE TABLE IF NOT EXISTS audit_logs (log_id INTEGER PRIMARY KEY, operator TEXT, role TEXT,
          action TEXT, pii_masked_count INTEGER, detail TEXT, created_at TEXT);
        CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, source_type TEXT, status TEXT,
          card_count INTEGER, duration_ms INTEGER, masked_fields_count INTEGER, message TEXT, created_at TEXT);
        """)


def put(c, key, value):
    c.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, json.dumps(value, ensure_ascii=False)))


def get(c, key, default=None):
    row = c.execute("SELECT value FROM settings WHERE name=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def audit(c, action, detail="", count=0, operator="系统", role="system"):
    c.execute("INSERT INTO audit_logs VALUES(NULL,?,?,?,?,?,?)", (operator, role, action, count, detail, now()))


def job(c, source, status, count, duration, masked, message):
    item = dict(job_id=uuid4().hex, source_type=source, status=status, card_count=count,
                duration_ms=duration, masked_fields_count=masked, message=message, created_at=now())
    c.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)", tuple(item.values()))
    audit(c, source, message, masked)
    return item


def rules(c):
    return Rules(**get(c, "rules", {}))


_lock = RLock()
_cache = OrderedDict()
def peek(key):
    return None

def read_cached(key,build):
    with connect() as c:
        return cached(c,key,lambda: build(c))

def cached(c, key, compute):
    """Read-only values. Never publish a writer's uncommitted snapshot."""
    if c.total_changes != _base:
        return compute()
    version = get(c, "data_version") or get(c, "version")
    if not version:
        return compute()
    token = (DB, version, key)
    with _lock:
        if token in _cache:
            _cache.move_to_end(token)
            return _cache[token]
    value = compute()
    with _lock:
        _cache[token] = value
        if len(_cache) > 32:
            _cache.popitem(last=False)
    return value


def load(c):
    return cached(c, "snapshot", lambda: _load(c))

def _load(c):
    s = get(c,"snapshot")
    states = {row[0]: row[1:] for row in c.execute("SELECT * FROM states")}
    for a in s["alerts"]:
        if a["alert_id"] in states:
            a["status"], a["updated_at"] = states[a["alert_id"]]
    return s


def rebuild(c, ref, config, cards=None, source="simulate", quality=None, start=None):
    start = start or perf_counter()
    importing = cards is not None
    generate = elapsed(start)
    t = perf_counter()
    s = scan(cards, ref, config)
    calc = s["calc_ms"] = elapsed(t)
    details = s.pop("details")
    t = perf_counter()
    write_ms = elapsed(t)
    c.execute("DELETE FROM details")
    c.executemany("INSERT INTO details VALUES(?,?,NULL)",
                  ((aid, json.dumps(d, ensure_ascii=False)) for aid, d in details.items()))
    if importing:
        put(c, "source", source)
        put(c, "batch", uuid4().hex)
    put(c, "version", uuid4().hex)
    put(c, "snapshot", s)
    put(c, "rules", config.model_dump())
    put(c, "count", len(cards))
    put(c, "ref", str(ref))
    view = overview(load(c), config)
    duration = elapsed(start)
    if not importing:
        audit(c, "rules_updated", config.model_dump_json())
        return dict(rules=config.model_dump(), recalc_ms=duration, overview=view)
    masked = (quality or {}).get("masked_fields_count", 0)
    item = job(c, source, "success", len(cards), duration, masked, f"完成三线扫描，推导宽限期 {s['derived_count']} 张")
    return dict(job_id=item["job_id"], card_count=len(cards), generate_ms=generate, calc_ms=calc,
                write_ms=write_ms, total_ms=duration, alerts_created=len(details), overview=view,
                quality=quality or {}, **(quality or {}))
