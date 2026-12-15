#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
version=$(node -p 'require("./package.json").version')
grep -Fxq "version = \"$version\"" Cargo.toml || { echo "Cargo and package versions differ" >&2; exit 1; }
npm run build
profile=debug
if [[ -n "${QUERYDECK_SIGN_IDENTITY:-}" ]]; then profile=release; fi
if [[ $profile == release ]]; then
    cargo build --locked --offline --release -j 4 --bin querydeck
else
    cargo build --locked --offline -j 4 --bin querydeck
fi
work=$(mktemp -d ./target/package.XXXXXXXX)
cleanup(){
    if [[ -d "$work/Previous.app" && ! -e QueryDeck.app && ! -L QueryDeck.app ]]; then
        mv "$work/Previous.app" QueryDeck.app || return 1
    fi
    if [[ ! -e "$work/Previous.app" ]]; then rm -rf "$work"; fi
}
trap cleanup EXIT
trap 'exit 1' INT HUP TERM
app="$work/QueryDeck.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources"
cp "target/$profile/querydeck" "$app/MacOS/QueryDeck"
strip -x "$app/MacOS/QueryDeck"
cp ui/QueryDeck.icns macos/update.sh "$app/Resources/"
cat > "$app/Info.plist" <<PLIST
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
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
if [[ $profile == release ]]; then
    codesign --force --options runtime --timestamp --sign "$QUERYDECK_SIGN_IDENTITY" "$work/QueryDeck.app"
    codesign --verify --strict "$work/QueryDeck.app"
    [[ ! -e "target/QueryDeck-$version.app" && ! -L "target/QueryDeck-$version.app" ]] || { echo "Release output already exists" >&2; exit 1; }
    mv "$work/QueryDeck.app" "target/QueryDeck-$version.app"
    exit
fi
codesign -f -s - "$work/QueryDeck.app"
codesign --verify --strict "$work/QueryDeck.app"
if [[ -e QueryDeck.app || -L QueryDeck.app ]]; then
    [[ ! -L QueryDeck.app && -d QueryDeck.app ]] || exit 1
    if lsof -t "$PWD/QueryDeck.app/Contents/MacOS/QueryDeck" >/dev/null 2>&1; then
        echo "Quit QueryDeck before replacing the development build." >&2; exit 1
    fi
    mv QueryDeck.app "$work/Previous.app"
fi
mv "$work/QueryDeck.app" QueryDeck.app
# Keep one previous local build. Signed upgrades use macos/update.sh instead.
if [[ -d "$work/Previous.app" ]]; then
    if [[ -d target/querydeck-previous.app && ! -L target/querydeck-previous.app ]]; then
        mv target/querydeck-previous.app "$work/Older.app"
    fi
    mv "$work/Previous.app" target/querydeck-previous.app
fi
