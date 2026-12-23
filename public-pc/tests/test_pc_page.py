"""Contract for the public, memory-only 500k simulator. Run from public-pc."""
import json
import re

from fastapi.testclient import TestClient

from backend import db, pc_page
from backend.app import app

client = TestClient(app)


def read_seed():
    response = client.get("/")
    assert response.status_code == 200
    assert 'frame-ancestors' in response.headers['content-security-policy']
    assert not re.search(r'<script[^>]+src=|<link rel="stylesheet"', response.text)
    assert int(response.headers["content-length"]) < 82000
    seed = re.search(r'id="pcSeed">(.+?)</script>', response.text, re.S)
    assert seed
    return response, json.loads(seed[1])


def test_initial_page_and_rankings():
    assert db.DB == ":memory:"
    response, seed = read_seed()
    assert "private" in response.headers["cache-control"]
    assert seed["retention"] == client.get("/api/retention").json()
    assert seed["rules"] == client.get("/api/rules").json()
    assert "top" not in seed and "overviewTopTableBody" not in response.text
    assert seed["notifications"]["total"] == client.get("/api/notifications").json()["total"]
    full = client.get("/api/dashboard/overview").json()
    assert full["kpi"] == seed["overview"]["kpi"]
    assert full["kpi"]["total_cards"] == 500000
    small = seed["overview"]["matrix_points"]
    assert 0 < len(small) <= 40 < len(full["matrix_points"])
    for line in ("all", "postpaid_overage", "prepaid_expire", "grace_expire"):
        key = "metric_primary" if line == "postpaid_overage" else "at_risk_revenue"
        def top(rows):
            filtered = [x for x in rows if line == "all" or x["risk_type"] == line]
            return sorted(filtered, key=lambda x: x[key], reverse=True)[:10]
        assert top(small) == top(full["matrix_points"])
    assert small == client.get("/api/pc/overview").json()["matrix_points"]


def test_embedded_data_is_inert():
    value = {"name": "</script><img src=x>&"}
    raw, _ = pc_page.encode((b"", b""), value)
    assert b"<" not in raw and b"&" not in raw
    assert json.loads(raw) == value


def test_receipt_changes_version_and_disables_browser_storage():
    response, seed = read_seed()
    assert "max-age=" in response.headers["cache-control"]
    before = seed["retention"]
    item = next(x for x in before["items"] if not x["seq"] and x["risk"] == "prepaid_expire")
    url = "/api/retention/" + item["task"] + "/visit"
    assert client.post(url, json=dict(seq=0, outcome="assigned", strategy="renew", channel="PC")).is_success
    response, sent = read_seed()
    assert "no-store" in response.headers["cache-control"]
    assert sent["retention"]["version"] != before["version"]
    seq = sent["retention"]["recent"][0]["seq"]
    assert client.post(url, json=dict(seq=seq, outcome="renewed", strategy="renew",
                                      amount=86000, channel="H5", resolve_id=item["alert_id"])).is_success
    response, updated = read_seed()
    assert "no-store" in response.headers["cache-control"]
    assert updated["retention"]["version"] != sent["retention"]["version"]
    assert updated["retention"]["summary"]["revenue"] == 86000
    assert updated["overview"]["kpi"]["resolved_alerts"] == before["resolved"] + 1
    assert updated["retention"]["version"] == client.get("/api/retention/revision").json()["version"]



def test_progressive_response_contains_usable_business_data_before_tail():
    import zlib
    from backend.app import pc_snapshot
    (raw, encoded), _ = pc_snapshot()
    decoder = zlib.decompressobj(wbits=31)
    first = decoder.decompress(encoded[:32768])
    assert b'pcSeed' in first and b"performance.mark('pc-summary')" in first
    assert b'"cards":500000' in first
    portrait = decoder.decompress(encoded[32768:49152])
    assert b"performance.mark('pc-portrait')" in first + portrait
    assert b'pc-interactive' not in first + portrait
    tail = decoder.decompress(encoded[49152:]) + decoder.flush()
    assert decoder.eof and b'pc-interactive' in tail
    assert first + portrait + tail == raw

def test_order_before_pagination():
    api=client
    manager=api.get("/api/retention").json()["items"][0]["manager"]
    for order, key in (("value",lambda r:-r["fee"]),("risk",lambda r:-r["score"]),
                       ("due",lambda r:r["due"] if r["due"] is not None else 1e9)):
        def load(page, size):
            res=api.get("/api/retention",params=dict(manager=manager,order=order,page=page,size=size))
            res.raise_for_status()
            assert res.json()["order"]==order
            return res.json()["items"]
        full=load(1,20)
        assert len(full)>2 and all(r["manager"]==manager for r in full)
        assert full==sorted(full,key=key)
        assert load(1,2)+load(2,2)==full[:4]
    assert api.get("/api/retention?order=unknown").status_code==422


def test_demo_and_plots_are_lazy():
    page,_=read_seed()
    story=client.get("/assets/story.js")
    plots=client.get("/assets/pc-plots.js")
    assert "export function start" in story.text and "story.js?v=" in page.text
    assert "story.js" not in page.text.split("pcSeed", 1)[0]
    assert "1354 的续约故事" not in page.text
    assert "pc-plots.js?v=" in page.text and "window.RiskCharts = (()" in plots.text
    assert "content-encoding" in story.headers and "content-encoding" in plots.headers
