#!/bin/sh
# Serve the demo locally. ES modules + pointer lock need http(s), not file://.
exec python3 -m http.server "${PORT:-8317}"
