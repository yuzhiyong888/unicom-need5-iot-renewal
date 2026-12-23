"""Local-only ASGI listener for the optional, temporary roadshow tunnel."""
import re
import socket
import threading

import uvicorn
from fastapi.responses import JSONResponse

from . import db

ALERT = r"api/alerts/ALT-[A-Z]{4}-[a-f0-9]{20}"
ROUTES = {
    "GET": re.compile(r"/(?:m/?|m/assets/(?:mobile\.css|mobile\.js|visits\.css|visits\.js|tongtong-mascot\.svg)"
                      r"|api/h5/bootstrap|api/retention(?:/revision)?|" + ALERT + r")"),
    "POST": re.compile(r"/(?:api/ai/query|api/retention/[a-f0-9]{24}/visit|api/notifications/send|"
                       + ALERT + r"/ai-advice)"),
    "PATCH": re.compile("/" + ALERT + "/status"),
}


class MobileOnly:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        pattern = ROUTES.get(scope.get("method"))
        if not pattern or not pattern.fullmatch(scope["path"]):
            await JSONResponse({"detail": "仅开放移动演示"}, status_code=403)(scope, receive, send)
            return
        token = db.public_demo.set(True)
        try:
            await self.app(scope, receive, send)
        finally:
            db.public_demo.reset(token)


def listen(app):
    # Separate listener avoids trusting a Host or forwarding header for access decisions.
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    config = uvicorn.Config(MobileOnly(app), lifespan="off", ws="none", log_config=None,
                            access_log=False, proxy_headers=False)
    server = uvicorn.Server(config)
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    return server, port
