#!/usr/bin/env sh
# Starts Sofacrew. The first time (no node_modules yet) it installs the dependencies and
# runs the doctor, which checks that Node.js, ffmpeg and the folders are in order.
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required: https://nodejs.org/ (current LTS)" >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "First start: installing dependencies..."
  npm ci --omit=dev
  npm run doctor
fi

exec node server/index.js
