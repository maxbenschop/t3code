# Shared settings for the fork's build and sync scripts. Sourced, never run.
# Override any of these in ~/.t3-board/env.

T3_BOARD_HOME="${T3_BOARD_HOME:-$HOME/.t3-board}"
[ -f "$T3_BOARD_HOME/env" ] && . "$T3_BOARD_HOME/env"

# Where finished builds are published; the installed app reads its updates from here.
T3_BOARD_FEED_DIR="${T3_BOARD_FEED_DIR:-$T3_BOARD_HOME/feed}"
# Baked into every build as its update feed, so changing it strands installed copies.
T3_BOARD_FEED_PORT="${T3_BOARD_FEED_PORT:-47613}"
# The branch that carries the board on top of upstream.
T3_BOARD_BRANCH="${T3_BOARD_BRANCH:-board}"
T3_BOARD_UPSTREAM="${T3_BOARD_UPSTREAM:-upstream}"
# Which upstream releases to follow: "stable" tags only, or "nightly" builds as well.
T3_BOARD_CHANNEL="${T3_BOARD_CHANNEL:-stable}"
# Where the board branch is shared; its new commits are taken in when they only add to ours.
T3_BOARD_ORIGIN="${T3_BOARD_ORIGIN:-origin}"
# What Finder and the Dock call this build, to tell it from the official app.
# The app's internal name is left alone: settings and keychain entries are stored under it.
T3_BOARD_APP_NAME="${T3_BOARD_APP_NAME:-T3 Code (Board)}"

export PATH="$HOME/.local/share/vite-plus/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

board_log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

board_notify() {
  osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1 || true
}

# The Developer ID every build is signed with. Updates only install over a build that carries
# the same identity, so this must not change between builds.
board_sign_identity() {
  if [ -n "${T3_BOARD_SIGN_IDENTITY:-}" ]; then
    printf '%s' "$T3_BOARD_SIGN_IDENTITY"
    return
  fi
  security find-identity -v -p codesigning |
    sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1
}
