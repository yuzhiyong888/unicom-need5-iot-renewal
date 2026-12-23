"""Self-contained first paint for the isolated public simulator only."""
from base64 import b64encode
import zlib
import json
import re

from .core.risk_engine import POST


def compact(overview):
    """Only four rankings use matrix_points. Keep stable ties and the original order."""
    points = overview["matrix_points"]
    chosen = set()
    for line in [None, *{row["risk_type"] for row in points}]:
        indices = [i for i, row in enumerate(points) if not line or row["risk_type"] == line]
        metric = "metric_primary" if line == POST else "at_risk_revenue"
        chosen.update(sorted(indices, key=lambda i: points[i][metric], reverse=True)[:10])
    return dict(overview, matrix_points=[points[i] for i in sorted(chosen)])


def template(root, pages):
    # Inline only explicitly shipped PC assets. Never resolve an incoming request path.
    def read(url):
        return (root / pages[url]).read_text(encoding="utf-8")

    def inline(url):
        script = read(url)
        if "</script" in script.lower():
            raise ValueError("Unsafe inline script tag in " + url)
        return "<script>" + script + "</script>"

    html = read("/")
    html = html.replace('<html lang="zh-CN">', '<html lang="zh-CN" class="pc-starting pc-cold">')
    for url in ("/assets/vendor/utilities.css", "/assets/app.css", "/assets/decision.css"):
        css = read(url)
        if "</style" in css.lower():
            raise ValueError("Unsafe inline style tag in " + url)
        html, count = re.subn(r'<link rel="stylesheet" href="' + re.escape(url) + r'[^"]*"\s*/?>',
                              lambda _: "<style>" + css + "</style>", html)
        if count != 1:
            raise ValueError("Expected stylesheet " + url)
    for name in ("pc-icons", "summary", "app", "portrait", "decision"):
        url = "/assets/" + name + ".js"
        html, count = re.subn(r'<script src="' + re.escape(url) + r'[^"]*"></script>',
                              lambda _: inline(url), html)
        if count != 1:
            raise ValueError("Expected script " + url)
    # Embed the local mascot once. Reuse it everywhere, including the favicon.
    mascot = "/assets/tongtong-mascot.svg"
    svg = re.sub(r'<!--.*?-->', '', read(mascot), flags=re.S)
    icon = b64encode(svg.encode()).decode()
    html = html.replace(mascot, "data:image/svg+xml;base64," + icon, 1)
    html = html.replace('src="' + mascot + '"', 'data-pc-avatar')
    html = html.replace('</body>', """<script>
    for(const img of document.querySelectorAll('img[data-pc-avatar]'))
      img.src=document.querySelector('link[rel=icon]').href;
    </script></body>""")
    html = html.replace("</head>", inline("/assets/first-paint.js") + "</head>")
    # Keep the two explicit boundaries even if other inline scripts are added.
    left, right = html.split("<!-- PC_FIRST_DATA -->")
    if right.count("<!-- PC_SUMMARY_END -->") != 1 or right.count("<!-- PC_FIRST_END -->") != 1:
        raise ValueError("Missing end of first screen")
    return (left + '<script type="application/json" id="pcSeed">').encode(), ('</script>' + right).encode()


def encode(shell, data):
    value = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    value = value.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")
    raw = shell[0] + value.encode() + shell[1]
    # Flush at a script boundary. The browser can render an interactive portrait
    # before the remaining panels have arrived, with no extra network round trip.
    metrics, _, rest = raw.partition(b"<!-- PC_SUMMARY_END -->")
    details, _, tail = rest.partition(b"<!-- PC_FIRST_END -->")
    # Treat boundary comments as build directives only.
    compressor = zlib.compressobj(8, wbits=31)
    parts = []
    for chunk in (metrics, details):
        parts.append(compressor.compress(chunk) + compressor.flush(zlib.Z_SYNC_FLUSH))
    parts.append(compressor.compress(tail) + compressor.flush())
    return metrics + details + tail, b"".join(parts)
