#!/usr/bin/env bash
# Brings the board branch up to the newest upstream stable release, proves the board still
# works, and publishes a build to the local update feed. The installed app then offers it
# through its own Update button. Anything that fails leaves the branch and the feed as they
# were, so the installed app keeps running the last good build.
#
# Usage: fork/sync.sh [--force]   (--force rebuilds even when already on the newest release)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/fork/env.sh"
cd "$ROOT"

STATUS="$T3_BOARD_HOME/status"
mkdir -p "$T3_BOARD_HOME"
finish() {
  # One line a person or an agent can read to see where the last run ended.
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >"$STATUS"
  board_log "$1"
}
fail() {
  finish "$1"
  board_notify "T3 Code board update needs attention" "$1"
  exit "${2:-1}"
}

LOCK="$T3_BOARD_HOME/sync.pid"
if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK")" 2>/dev/null; then
  board_log "Another sync is running."
  exit 0
fi
echo $$ >"$LOCK"
trap 'rm -f "$LOCK"' EXIT

[ "$(git rev-parse --abbrev-ref HEAD)" = "$T3_BOARD_BRANCH" ] ||
  fail "blocked: the checkout is not on the $T3_BOARD_BRANCH branch"
[ -z "$(git status --porcelain)" ] ||
  fail "blocked: the checkout has uncommitted changes"

# Board changes pushed from another Mac come first, when they only add to this checkout.
PULLED=""
if git fetch --quiet "$T3_BOARD_ORIGIN" "$T3_BOARD_BRANCH" 2>/dev/null &&
  ! git merge-base --is-ancestor "$T3_BOARD_ORIGIN/$T3_BOARD_BRANCH" HEAD &&
  git merge-base --is-ancestor HEAD "$T3_BOARD_ORIGIN/$T3_BOARD_BRANCH"; then
  git merge --quiet --ff-only "$T3_BOARD_ORIGIN/$T3_BOARD_BRANCH"
  PULLED=1
  board_log "Took in the board changes from $T3_BOARD_ORIGIN."
fi

git fetch --quiet --tags "$T3_BOARD_UPSTREAM"
# Newest first. A nightly sorts before the stable release of its version. Read whole, not piped
# into head: with pipefail, a reader that stops early fails the script.
release_pattern='^v[0-9]+\.[0-9]+\.[0-9]+$'
if [ "$T3_BOARD_CHANNEL" = nightly ]; then
  release_pattern='^v[0-9]+\.[0-9]+\.[0-9]+(-nightly\.[0-9]+\.[0-9]+)?$'
fi
RELEASES="$(git -c versionsort.suffix=-nightly tag --list 'v[0-9]*' --sort=-v:refname |
  grep -E "$release_pattern" || true)"
LATEST="$(printf '%s\n' "$RELEASES" | sed -n 1p)"
CURRENT=""
while read -r tag; do
  if [ -n "$tag" ] && git merge-base --is-ancestor "$tag" HEAD; then CURRENT="$tag"; break; fi
done <<<"$RELEASES"
VERSION="${LATEST#v}"

if [ "$LATEST" = "$CURRENT" ] && [ "${1:-}" != "--force" ] && [ -z "$PULLED" ]; then
  if [ -f "$T3_BOARD_FEED_DIR/latest-mac.yml" ] &&
    grep -q "^version: $VERSION$" "$T3_BOARD_FEED_DIR/latest-mac.yml"; then
    finish "up to date: $LATEST"
    exit 0
  fi
  board_log "On $LATEST but the feed has no build of it yet."
fi

BEFORE="$(git rev-parse HEAD)"
undo() { git merge --abort 2>/dev/null || true; git reset --quiet --hard "$BEFORE"; }

if [ "$LATEST" != "$CURRENT" ]; then
  board_log "Merging $LATEST over $CURRENT"
  if ! git merge --quiet --no-edit "$LATEST" >/dev/null 2>&1; then
    # Upstream's copy of a generated file is right; the board's part is put back below.
    for generated in apps/web/src/routeTree.gen.ts pnpm-lock.yaml; do
      if git diff --name-only --diff-filter=U | grep -qx "$generated"; then
        git checkout --theirs -- "$generated" && git add -- "$generated"
      fi
    done
    CONFLICTS="$(git diff --name-only --diff-filter=U | tr '\n' ' ')"
    if [ -n "$CONFLICTS" ]; then
      undo
      fail "conflict: $LATEST changes the same lines as the board in: $CONFLICTS" 2
    fi
    git commit --quiet --no-edit --no-verify
  fi
fi

board_log "Installing dependencies"
vp install >/dev/null 2>&1 || { undo; fail "failed: dependencies for $LATEST did not install" 3; }

node fork/regen-routes.mjs || { undo; fail "failed: the route tree did not regenerate" 3; }
if [ -n "$(git status --porcelain apps/web/src/routeTree.gen.ts)" ]; then
  git commit --quiet --no-verify -m "chore(web): regenerate the route tree for the board" \
    -- apps/web/src/routeTree.gen.ts
fi

board_log "Checking the board against $LATEST"
verify() {
  vp run --filter @t3tools/contracts --filter t3 --filter @t3tools/web typecheck &&
    (cd apps/server && vp test run src/issue) &&
    (cd apps/web && vp test run src/components/board)
}
if ! verify >"$T3_BOARD_HOME/verify.log" 2>&1; then
  undo
  fail "failed: the board does not pass its checks on $LATEST (see $T3_BOARD_HOME/verify.log)" 3
fi

if ! fork/build.sh "$VERSION"; then
  undo
  fail "failed: $LATEST did not build" 4
fi

finish "published: $LATEST"
if [ -n "$(board_sign_identity)" ]; then
  board_notify "T3 Code $VERSION is ready" "Use the Update button in T3 Code to install it."
else
  board_notify "T3 Code $VERSION is ready" "Run ~/t3code/fork/install.sh, then quit T3 Code to install it."
fi
