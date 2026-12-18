#!/bin/sh
# Serve the demo locally. ES modules + pointer lock need http(s), not file://.
# Bound to loopback on purpose: reach it via localhost, or from other tailnet
# devices through `tailscale serve --bg --https=8443 http://localhost:8317`
# (https://zacklab.tailf16d55.ts.net:8443) — never expose the bare port.
# Send no-cache headers so edited ES modules / map files are picked up on reload
# instead of being served from Chrome's heuristic module cache.
PORT="${PORT:-8317}"
exec python3 - "$PORT" <<'PY'
import http.server
import sys

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

port = int(sys.argv[1])
http.server.ThreadingHTTPServer.allow_reuse_address = True
srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), NoCacheHandler)
print(f'Serving ZPF on http://127.0.0.1:{port}/ (no-cache)', flush=True)
try:
    srv.serve_forever()
except KeyboardInterrupt:
    pass
PY
