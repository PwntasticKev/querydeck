#!/bin/bash
# One-time setup: stores the macOS signing and notarization secrets in the
# GitHub "release" environment (only jobs on main can read them).
# Run on the Mac that holds the Developer ID Application certificate.
set -euo pipefail
repo=${QUERYDECK_REPO:-PwntasticKev/querydeck}
identity=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)
[[ -n $identity ]] || { echo "No Developer ID Application identity in the keychain." >&2; exit 1; }
team=$(sed -n 's/.*(\([A-Z0-9]\{10\}\))$/\1/p' <<< "$identity")
echo "Using: $identity"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
p12_password=$(openssl rand -hex 24)
echo "Export the certificate: in Keychain Access, right-click \"$identity\","
echo "choose Export, save it as $work/cert.p12, and use this password:"
echo "  $p12_password"
read -r -p "Press Return when the file is saved... "
[[ -s $work/cert.p12 ]] || { echo "Missing $work/cert.p12" >&2; exit 1; }

read -r -p "Apple ID email for notarization: " apple_id
read -r -s -p "App-specific password (appleid.apple.com > Sign-In and Security): " app_password; echo

set_secret() { gh secret set "$1" --repo "$repo" --env release --body "$2"; }
set_secret MACOS_CERT_P12 "$(base64 -i "$work/cert.p12")"
set_secret MACOS_CERT_PASSWORD "$p12_password"
set_secret MACOS_SIGN_IDENTITY "$identity"
set_secret APPLE_TEAM_ID "$team"
set_secret APPLE_ID "$apple_id"
set_secret APPLE_APP_PASSWORD "$app_password"
echo "Done. The next merge to main publishes a signed, notarized release."
