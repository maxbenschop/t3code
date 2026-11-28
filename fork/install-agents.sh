#!/usr/bin/env bash
# Installs (or, with --remove, removes) the two launch agents the fork's updates rely on:
# one serves the local update feed, the other runs fork/sync.sh once a day.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/fork/env.sh"

AGENTS="$HOME/Library/LaunchAgents"
FEED_LABEL="local.t3code-board.feed"
SYNC_LABEL="local.t3code-board.sync"
DOMAIN="gui/$(id -u)"

unload() {
  launchctl bootout "$DOMAIN/$1" 2>/dev/null || true
  rm -f "$AGENTS/$1.plist"
}

unload "$FEED_LABEL"
unload "$SYNC_LABEL"
if [ "${1:-}" = "--remove" ]; then
  board_log "Removed the feed and sync launch agents."
  exit 0
fi

mkdir -p "$AGENTS" "$T3_BOARD_FEED_DIR"

cat >"$AGENTS/$FEED_LABEL.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$FEED_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/python3</string>
    <string>$ROOT/fork/feed-server.py</string>
    <string>$T3_BOARD_FEED_DIR</string>
    <string>$T3_BOARD_FEED_PORT</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$T3_BOARD_HOME/feed.log</string>
</dict>
</plist>
PLIST

cat >"$AGENTS/$SYNC_LABEL.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$SYNC_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$ROOT/fork/sync.sh</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>30</integer></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$T3_BOARD_HOME/sync.log</string>
  <key>StandardErrorPath</key><string>$T3_BOARD_HOME/sync.log</string>
</dict>
</plist>
PLIST

launchctl bootstrap "$DOMAIN" "$AGENTS/$FEED_LABEL.plist"
launchctl bootstrap "$DOMAIN" "$AGENTS/$SYNC_LABEL.plist"
board_log "Feed is served at http://localhost:$T3_BOARD_FEED_PORT; sync runs daily at 10:30."
