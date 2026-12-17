#!/bin/bash
# Boot script: restore remembered packages (if a volume is attached), then start the server.
export HOME="${TERM_HOME:-/root}"
mkdir -p "$HOME"

if [ -s "$HOME/.pkglist" ]; then
  (
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq && apt-get install -y -qq $(cat "$HOME/.pkglist")
  ) > /tmp/pkg-restore.log 2>&1 &
fi

exec node /app/server.js
