#!/usr/bin/env bash
# Builds the desktop app and its disk image into .cache/desktop/. Nothing is signed, installed, opened or sent.
#   apps/desktop/build.sh             the app and the image
#   apps/desktop/build.sh --measure   the same, and then docs/desktop.measured.json from the program that was built
# The bundler of the window library is not used: it wants a package of npm, and opens windows of the Finder for the image.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
source scripts/env.sh
[ "$(uname -s)" = Darwin ] || { echo "the desktop app is built on macOS only" >&2; exit 2; }

word() { sed -n "s/^$1 = \"\(.*\)\"\$/\1/p" brand.toml; }
name="$(word name)"
bundle_id="$(word bundle_id)"
scheme="$(word command)"
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' apps/desktop/Cargo.toml | head -1)"
place="$PWD/.cache/desktop"
app="$place/$name.app"

cargo build --offline --locked --release --manifest-path apps/desktop/Cargo.toml -p desktop-shell

# Only what this script has made before is replaced.
mkdir -p "$place"
rm -rf "$app" "$place/icon.iconset" "$place/image" "$place/$name.dmg" "$place/raw.dmg"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$place/icon.iconset" "$place/image"
install -m 755 "$CARGO_TARGET_DIR/release/desktop-shell" "$app/Contents/MacOS/desktop"

for size in 16 32 128 256 512; do
  sips -z "$size" "$size" apps/desktop/src-tauri/icons/icon.png --out "$place/icon.iconset/icon_${size}x$size.png" >/dev/null
  twice=$((size * 2))
  sips -z "$twice" "$twice" apps/desktop/src-tauri/icons/icon.png --out "$place/icon.iconset/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$place/icon.iconset" -o "$app/Contents/Resources/icon.icns"

# One address scheme is registered: a link that shows a conversation and does nothing else (core/src/link.rs). No type of file and no start at login
# is. Plain http is allowed to this computer only.
cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>$bundle_id</string>
  <key>CFBundleExecutable</key><string>desktop</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array><string>en</string><string>el</string></array>
  <key>CFBundleURLTypes</key>
  <array><dict>
    <key>CFBundleURLName</key><string>$bundle_id.session</string>
    <key>CFBundleTypeRole</key><string>Viewer</string>
    <key>CFBundleURLSchemes</key><array><string>$scheme</string></array>
  </dict></array>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST
plutil -lint -s "$app/Contents/Info.plist"

# `makehybrid` writes the image without mounting it, so nothing appears on the desktop meanwhile.
cp -R "$app" "$place/image/"
ln -s /Applications "$place/image/Applications"
hdiutil makehybrid -quiet -hfs -hfs-volume-name "$name" -o "$place/raw.dmg" "$place/image"
hdiutil convert -quiet "$place/raw.dmg" -format UDZO -o "$place/$name.dmg"
hdiutil verify -quiet "$place/$name.dmg"
rm -rf "$place/raw.dmg" "$place/image" "$place/icon.iconset"

echo "app:   $app ($(du -sk "$app" | cut -f1) KiB)"
echo "image: $place/$name.dmg ($(($(stat -f %z "$place/$name.dmg") / 1024)) KiB)"
if [ "${1:-}" = --measure ]; then
  .venv/bin/python apps/desktop/measure.py "$app" "$place/$name.dmg"
fi
