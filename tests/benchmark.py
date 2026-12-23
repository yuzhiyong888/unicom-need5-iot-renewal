"""Run from repository root with python tests/benchmark.py 500000 (optional psutil on Windows)."""
import os
import statistics
import sys
import tempfile
from pathlib import Path
from time import perf_counter

from fastapi.testclient import TestClient

sys.path.insert(0, os.getcwd())
from backend import db
from backend.app import app
from backend.core.simulator import simulate


class Probe:
    def __init__(self):
        self.times = []

    async def __call__(self, scope, receive, send):
        start = perf_counter()
        await app(scope, receive, send)
        if scope["type"] == "http":
            self.times.append((perf_counter() - start) * 1000)


def metrics(values):
    warm = values[1:]
    return tuple(round(x, 2) for x in (values[0], statistics.median(warm), sorted(warm)[28]))


def benchmark(n):
    with tempfile.TemporaryDirectory() as directory:
        db.DB = Path(directory) / "bench.db"
        db.init()
        start = perf_counter()
        cards = simulate(n)
        generated = db.elapsed(start)
        with db.connect(True) as c:
            result = db.rebuild(c, "2026-07-25", db.rules(c), cards)
        print(n, "generate", generated, "scan", result["calc_ms"], "rebuild", result["total_ms"])
        try:
            import psutil
            print("peak working set MiB", psutil.Process().memory_info().peak_wset // 1048576)
        except (ImportError, AttributeError):
            pass
        probe = Probe()
        with TestClient(probe) as api:
            for path in ["dashboard/overview", "customers", "h5/bootstrap"]:
                probe.times.clear()
                times = []
                for _ in range(31):
                    t = perf_counter()
                    response = api.get("/api/" + path)
                    times.append((perf_counter() - t) * 1000)
                    response.raise_for_status()
                print(path, "first/p50/p95 ms", "ASGI", metrics(probe.times), "client", metrics(times), flush=True)


if __name__ == "__main__":
    benchmark(int(sys.argv[1]))
