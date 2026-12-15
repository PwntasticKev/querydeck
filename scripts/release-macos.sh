#!/bin/bash
# Builds a universal, Developer ID signed, notarized QueryDeck release.
# Usage: scripts/release-macos.sh <version> <output-dir>
# Required env: QUERYDECK_SIGN_IDENTITY
# Notarization env: APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD
#   (set QUERYDECK_SKIP_NOTARIZE=1 only for local dry runs)
set -euo pipefail
cd "$(dirname "$0")/.."
source macos/bundle.sh

version=${1:?version required}
out=${2:?output directory required}
[[ $version =~ ^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$ ]] ||
    { echo "Invalid version: $version" >&2; exit 1; }
[[ $(node -p 'require("./package.json").version') == "$version" ]] ||
    { echo "package.json is not stamped with $version" >&2; exit 1; }
: "${QUERYDECK_SIGN_IDENTITY:?Set QUERYDECK_SIGN_IDENTITY to the Developer ID Application identity}"
if [[ ${QUERYDECK_SKIP_NOTARIZE:-} != 1 ]]; then
    : "${APPLE_ID:?}" "${APPLE_TEAM_ID:?}" "${APPLE_APP_PASSWORD:?}"
fi

npm run build
for target in aarch64-apple-darwin x86_64-apple-darwin; do
    cargo build --locked --release --target "$target" --bin querydeck
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
lipo -create -output "$work/querydeck" \
    target/aarch64-apple-darwin/release/querydeck \
    target/x86_64-apple-darwin/release/querydeck
app="$work/QueryDeck.app"
write_bundle "$app" "$work/querydeck" "$version"
codesign --force --options runtime --timestamp --sign "$QUERYDECK_SIGN_IDENTITY" "$app"
codesign --verify --deep --strict --verbose=2 "$app"

notarize() {
    [[ ${QUERYDECK_SKIP_NOTARIZE:-} == 1 ]] && return 0
    xcrun notarytool submit "$1" --wait --timeout 30m \
        --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD"
}

ditto -c -k --keepParent "$app" "$work/notarize.zip"
notarize "$work/notarize.zip"
if [[ ${QUERYDECK_SKIP_NOTARIZE:-} != 1 ]]; then
    xcrun stapler staple "$app"
    spctl --assess --type execute --verbose=2 "$app"
fi

mkdir -p "$out"
zip="$out/QueryDeck-$version-macos.zip"
dmg="$out/QueryDeck-$version-macos.dmg"
ditto -c -k --keepParent "$app" "$zip"

mkdir "$work/dmg"
ditto "$app" "$work/dmg/QueryDeck.app"
ln -s /Applications "$work/dmg/Applications"
hdiutil create -quiet -volname "QueryDeck $version" -srcfolder "$work/dmg" -ov -format UDZO "$dmg"
codesign --force --timestamp --sign "$QUERYDECK_SIGN_IDENTITY" "$dmg"
notarize "$dmg"
[[ ${QUERYDECK_SKIP_NOTARIZE:-} == 1 ]] || xcrun stapler staple "$dmg"
echo "Built $zip and $dmg"
