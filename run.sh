#!/bin/sh
# Serve the demo locally. ES modules + pointer lock need http(s), not file://.
# Bound to loopback on purpose: reach it via localhost, or from other tailnet
# devices through `tailscale serve --bg --https=8443 http://localhost:8317`
# (https://zacklab.tailf16d55.ts.net:8443) — never expose the bare port.
exec python3 -m http.server "${PORT:-8317}" --bind 127.0.0.1
