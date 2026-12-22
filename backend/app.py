from pathlib import Path
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse

app = FastAPI(title="物联网存量客户续约风险 AI 画像与智能预警系统", version="0.1.0")

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_INDEX = ROOT_DIR / "frontend" / "index.html"


@app.get("/api/health")
def health():
    return JSONResponse({"status": "ok", "project": "unicom-need5-iot-renewal"})


@app.get("/")
def index():
    if FRONTEND_INDEX.exists():
        return FileResponse(FRONTEND_INDEX)
    return JSONResponse({"message": "Frontend not built yet."})
