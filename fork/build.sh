#!/usr/bin/env bash
# Builds the desktop app from this checkout, signs it, and publishes it to the local update
# feed. Usage: fork/build.sh <version>
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/fork/env.sh"

VERSION="${1:?usage: fork/build.sh <version>}"
ARCH="$(uname -m)"
IDENTITY="$(board_sign_identity)"
if [ -z "$IDENTITY" ]; then
  # Without a Developer ID the app is signed for this Mac alone. It runs, but its Update button
  # cannot install a later build over it: fork/install.sh does that instead.
  board_log "No Developer ID Application certificate; signing for this Mac only."
  IDENTITY="-"
fi

OUT="$(mktemp -d "${TMPDIR:-/tmp}/t3-board-build.XXXXXX")"
TRANSLATIONS="apps/web/src/i18n/translations"
cleanup() {
  # Catalogs are regenerated per build and never committed: upstream rewrites them every release.
  git -C "$ROOT" checkout -- "$TRANSLATIONS" 2>/dev/null || true
  rm -rf "$OUT"
}
trap cleanup EXIT

cd "$ROOT"
board_log "Regenerating translation catalogs"
(cd apps/web && vp run i18n:generate >/dev/null)

board_log "Building $VERSION for $ARCH"
vp env exec -- node scripts/build-desktop-artifact.ts \
  --platform mac --target dmg --arch "$ARCH" \
  --build-version "$VERSION" \
  --mock-updates --mock-update-server-port "$T3_BOARD_FEED_PORT" \
  --output-dir "$OUT/raw"

ZIP_NAME="T3-Code-$VERSION-$ARCH.zip"
mkdir "$OUT/app"
ditto -x -k "$OUT/raw/$ZIP_NAME" "$OUT/app"
BUILT="$(find "$OUT/app" -maxdepth 1 -name '*.app' | head -1)"
APP="$OUT/app/$T3_BOARD_APP_NAME.app"
[ "$BUILT" = "$APP" ] || mv "$BUILT" "$APP"
# Only the display name: Electron finds its helper apps by CFBundleName and dies without them.
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $T3_BOARD_APP_NAME" "$APP/Contents/Info.plist"

board_log "Signing as $IDENTITY"
codesign --force --deep --timestamp=none --sign "$IDENTITY" "$APP"
codesign --verify --deep --strict "$APP"

# A build that cannot start must never reach the feed. Electron reports a broken bundle on
# stderr within a moment of launch, before it opens a window or touches any data.
EXECUTABLE="$APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
if "$EXECUTABLE" --version 2>&1 | grep -q "FATAL"; then
  board_log "The signed app fails to start; not publishing."
  exit 1
fi

# An update installs only when it meets the running app's own signing requirement. Check the
# build against the installed app now, rather than find out from a failed update.
INSTALLED="${T3_BOARD_INSTALLED_APP:-$HOME/Applications/$(basename "$APP")}"
[ -d "$INSTALLED" ] || INSTALLED="/Applications/$(basename "$APP")"
if [ -d "$INSTALLED" ]; then
  REQUIREMENT="$(codesign -d -r- "$INSTALLED" 2>/dev/null | sed -n 's/^designated => //p')"
  if [ -n "$REQUIREMENT" ] && ! codesign --verify -R="$REQUIREMENT" "$APP" 2>/dev/null; then
    board_log "Note: the installed app is signed differently, so it cannot update to this build."
    board_log "Install it by hand once: $T3_BOARD_FEED_DIR/$ZIP_NAME"
  fi
fi

ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT/$ZIP_NAME"
SHA512="$(shasum -a 512 "$OUT/$ZIP_NAME" | cut -d' ' -f1 | xxd -r -p | base64)"
SIZE="$(stat -f%z "$OUT/$ZIP_NAME")"
cat >"$OUT/latest-mac.yml" <<YML
version: $VERSION
files:
  - url: $ZIP_NAME
    sha512: $SHA512
    size: $SIZE
path: $ZIP_NAME
sha512: $SHA512
releaseDate: '$(date -u '+%Y-%m-%dT%H:%M:%S.000Z')'
YML

# The archive lands before the manifest that names it, so a check never sees a missing file.
mkdir -p "$T3_BOARD_FEED_DIR"
mv "$OUT/$ZIP_NAME" "$T3_BOARD_FEED_DIR/$ZIP_NAME"
mv "$OUT/latest-mac.yml" "$T3_BOARD_FEED_DIR/latest-mac.yml"
find "$T3_BOARD_FEED_DIR" -maxdepth 1 -type f ! -name "$ZIP_NAME" ! -name 'latest-mac.yml' -delete

board_log "Published $VERSION to $T3_BOARD_FEED_DIR"
