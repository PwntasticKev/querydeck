#!/bin/bash
# Shared app bundle layout for package.sh (development) and release-macos.sh.
# Keep the identifier and executable name stable: the update helper checks them.
write_bundle() {
    local bundle=$1 binary=$2 version=$3 root
    root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
    mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
    cp "$binary" "$bundle/Contents/MacOS/QueryDeck"
    strip -x "$bundle/Contents/MacOS/QueryDeck"
    cp "$root/ui/QueryDeck.icns" "$root/macos/update.sh" "$bundle/Contents/Resources/"
    cat > "$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>QueryDeck</string>
<key>CFBundleIconFile</key><string>QueryDeck.icns</string>
<key>CFBundleName</key><string>QueryDeck</string>
<key>CFBundleIdentifier</key><string>local.strata.desktop</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
}
