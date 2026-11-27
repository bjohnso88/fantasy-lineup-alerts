#!/usr/bin/env bash
# Renders docs/mockups/*.html to docs/images/*.png with headless Chrome (macOS path by default).
# Usage: npm run mockups   (set CHROME=/path/to/chrome to override)
set -euo pipefail
cd "$(dirname "$0")/.."
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for f in docs/mockups/*.html; do
  name=$(basename "$f" .html)
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
    --window-size=1260,880 --screenshot="docs/images/$name.png" "file://$PWD/$f" >/dev/null 2>&1
  echo "docs/images/$name.png"
done
