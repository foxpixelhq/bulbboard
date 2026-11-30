#!/bin/sh
# Builds Bulbboard.app from mac/Bulbboard.swift with the Swift compiler that comes with Xcode's command
# line tools. Nothing is downloaded. `bulbboard app` (src/macApp.ts) runs it for ~/Applications; `npm run
# app` for dist/ of a clone. The bundle id comes from src/brand.ts (BUNDLE_ID; lib/brand.js in a package).
#
#   sh mac/build-app.sh [--out <folder>] [--root <install folder>]
#
# --out: where Bulbboard.app goes (default: dist/ of this install). --root: the folder the app starts the
# server from, which is the stable one of a Homebrew install (opt/, never the versioned Cellar); default:
# this install's own folder.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist"
saved_root="$root"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) [ $# -ge 2 ] || { echo "--out needs a folder"; exit 2; }; out="$2"; shift 2 ;;
    --root) [ $# -ge 2 ] || { echo "--root needs a folder"; exit 2; }; saved_root="$2"; shift 2 ;;
    *) echo "Unknown option $1. Usage: sh mac/build-app.sh [--out <folder>] [--root <install folder>]"; exit 2 ;;
  esac
done
app="$out/Bulbboard.app"
work="$out/.build"

command -v swiftc >/dev/null || { echo "swiftc is missing. Install the command line tools: xcode-select --install"; exit 1; }

# The bundle id, from its one source; the path is data for node, never part of its source.
brand="$root/src/brand.ts"
[ -f "$brand" ] || brand="$root/lib/brand.js"
bundle_id="$(node --input-type=module -e 'import { pathToFileURL } from "node:url"; const b = await import(pathToFileURL(process.argv[1]).href); console.log(b.BUNDLE_ID)' "$brand")"
case "$bundle_id" in
  '' | *[!A-Za-z0-9.-]*) echo "No usable bundle id in $brand: '$bundle_id'"; exit 1 ;;
esac

rm -rf "$app" "$work"
mkdir -p "$out" "$app/Contents/MacOS" "$app/Contents/Resources" "$work/AppIcon.iconset"

# -target names the oldest macOS the app promises (README, LSMinimumSystemVersion below), so a call to an API
# newer than macOS 13 fails this build on a newer Mac instead of crashing on a 13.
swiftc -O -target "$(uname -m)-apple-macos13.0" -o "$app/Contents/MacOS/Bulbboard" "$root/mac/Bulbboard.swift" -framework AppKit -framework WebKit

# Dock icon from mac/icon.svg: Quick Look renders it, sips scales it, iconutil packs it.
qlmanage -t -s 1024 -o "$work" "$root/mac/icon.svg" >/dev/null 2>&1
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$work/icon.svg.png" --out "$work/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$work/icon.svg.png" --out "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns -o "$app/Contents/Resources/AppIcon.icns" "$work/AppIcon.iconset"

escaped_root="$(printf '%s' "$saved_root" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g')"
version="$(node -p "require(process.argv[1]).version" "$root/package.json")"
# What this app was built from: the server compares it with mac/Bulbboard.swift of the install and offers
# "Rebuild the app" when they differ (src/macApp.ts).
source_hash="$(shasum -a 256 "$root/mac/Bulbboard.swift" | cut -d' ' -f1)"
# write_plist <bundle> <bundle id>
write_plist() {
cat >"$1/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Bulbboard</string>
  <key>CFBundleDisplayName</key>
  <string>Bulbboard</string>
  <key>CFBundleIdentifier</key>
  <string>$2</string>
  <key>CFBundleExecutable</key>
  <string>Bulbboard</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>$version</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>BulbboardRoot</key>
  <string>$escaped_root</string>
  <key>BulbboardAppSource</key>
  <string>$source_hash</string>
</dict>
</plist>
PLIST
}

# Ad-hoc signature: enough for this Mac. Sharing the app needs a Developer ID and notarisation.
# Folders synced by iCloud add extended attributes that codesign refuses.
# sign <bundle>
sign() {
  xattr -cr "$1"
  codesign --force --sign - "$1" >/dev/null
}

write_plist "$app" "$bundle_id"
sign "$app"
rm -rf "$work"
echo "Built $app"
echo "Open it with: open \"$app\" (or drag it to /Applications)."
