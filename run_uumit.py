"""UUMit HTTP application. Share 127.0.0.1:8035 only, never the PC port."""
import base64
import re
from functools import lru_cache

import uvicorn

if __name__=="__main__":
    from backend.dialogue import use_local_config
    use_local_config()
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.middleware.gzip import GZipMiddleware

from backend import db
from backend.app import H5_DIR, app
from backend.mobile_gateway import MobileOnly

PORT = 8035
mobile = MobileOnly(app)


@lru_cache(maxsize=1)
def mobile_page():
    """Ship all local UI assets in one request, using the same source as /m."""
    assets = H5_DIR / "assets"
    page = (H5_DIR / "index.html").read_text(encoding="utf8")
    icon = base64.b64encode((assets / "tongtong-mascot.svg").read_bytes()).decode()
    page = page.replace("/m/assets/tongtong-mascot.svg", "data:image/svg+xml;base64," + icon)
    page = page.replace("客户经理随身预警工作台", "UUMit · 模拟数据联动")
    page = page.replace("模拟短信 / 群通知", "模拟短信").replace("DeepSeek 精修", "本地话术")
    for name in ("mobile", "visits"):
        css = (assets / (name + ".css")).read_text(encoding="utf8")
        js = (assets / (name + ".js")).read_text(encoding="utf8")
        js = js.replace("DeepSeek 精修", "本地话术").replace("DeepSeek 推演中", "话术生成中")
        page = re.sub(r'<link rel="stylesheet" href="/m/assets/' + name + r'\.css"[^>]*>',
                      lambda _: "<style>" + css + "</style>", page)
        page = re.sub(r'<script src="/m/assets/' + name + r'\.js[^"]*"></script>',
                      lambda _: "<script>" + js + "</script>", page)
    # Respect gateways that present the same application below a path prefix.
    return page.replace("</head>", r"""<script>
      window.UNICOM_MOBILE_GATEWAY = location.pathname.replace(/\/m\/?$/, '').replace(/\/$/, '');
    </script></head>""")


async def gateway(scope, receive, send):
    path = scope["path"]
    if path in ("/", "/m", "/m/") and scope["method"] in ("GET", "HEAD"):
        response = HTMLResponse(mobile_page(), headers={
            "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "connect-src 'self'; base-uri 'none'; form-action 'self'",
        })
        return await response(scope, receive, send)
    if not path.startswith("/api/"):
        return await JSONResponse({"detail": "仅开放通通助手 H5"}, status_code=404)(scope, receive, send)
    # MobileOnly also enforces the data-source check in each database transaction.
    await mobile(scope, receive, send)


application = GZipMiddleware(gateway, minimum_size=1024, compresslevel=4)

if __name__ == "__main__":
    if not db.DB.exists():
        raise SystemExit("请先在 PC 后台生成模拟数据")
    mobile_page()
    uvicorn.run(application, host="127.0.0.1", port=PORT, lifespan="off",
                ws="none", access_log=False, proxy_headers=False)
