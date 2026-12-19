#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin:$PATH"
export NEXT_TELEMETRY_DISABLED=1
if lsof -nP -iTCP:4317 -sTCP:LISTEN >/dev/null; then
 echo "Port 4317 is in use. If Studio is already running, visit http://127.0.0.1:4317"
 exit 0
fi
if [ ! -x node_modules/.bin/tsx ]; then npm ci; fi
if [ ! -f .next/BUILD_ID ]; then npm run build; fi
npm start
