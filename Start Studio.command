#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin:$PATH"
command -v node >/dev/null || { echo "Install Node.js 24 LTS from https://nodejs.org/ then reopen this file."; exit 1; }
exec node setup/start.mjs
