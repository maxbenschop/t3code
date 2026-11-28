#!/usr/bin/env bash
# Installs the build in the local feed over the installed app, for changes of the fork's own
# that ship between upstream releases: the version does not change then, so the app's Update
# button has nothing to offer. Waits for the app to quit, swaps it, and opens it again.
#
# Usage: fork/install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/fork/env.sh"

TARGET="${T3_BOARD_INSTALLED_APP:-$HOME/Applications/$T3_BOARD_APP_NAME.app}"
ZIP="$T3_BOARD_FEED_DIR/$(sed -n 's/^path: //p' "$T3_BOARD_FEED_DIR/latest-mac.yml")"
[ -f "$ZIP" ] || { board_log "No build in $T3_BOARD_FEED_DIR."; exit 1; }

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/t3-board-install.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
ditto -x -k "$ZIP" "$STAGE"
NEW="$(find "$STAGE" -maxdepth 1 -name '*.app' | head -1)"
codesign --verify --deep --strict "$NEW"

# A fixed-string match: the app's name has parentheses, which pgrep would read as a pattern.
# grep reads all of ps: with pipefail, -q would close the pipe early and fail the check.
running() { ps -axo comm= | grep -F "$TARGET/Contents/MacOS/" >/dev/null; }
if running; then
  board_log "Waiting for $(basename "$TARGET" .app) to quit…"
  while running; do /bin/sleep 1; done
fi

if [ -d "$TARGET" ]; then
  rm -rf "$TARGET.previous"
  mv "$TARGET" "$TARGET.previous"
fi
if mv "$NEW" "$TARGET"; then
  rm -rf "$TARGET.previous"
else
  mv "$TARGET.previous" "$TARGET"
  board_log "The swap failed; the previous app is back in place."
  exit 1
fi
board_log "Installed $(basename "$ZIP")"
open "$TARGET"
