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
echo "choose Export, press Command+Shift+G in the save dialog to go to:"
echo "  $work"
echo "Save it there as cert.p12 (Personal Information Exchange) with this password:"
echo "  $p12_password"
read -r -p "Press Return when the file is saved... "
[[ -s $work/cert.p12 ]] || { echo "Missing $work/cert.p12" >&2; exit 1; }

read -r -p "Apple ID email for notarization: " apple_id
read -r -s -p "App-specific password (appleid.apple.com > Sign-In and Security): " app_password; echo

# Only main may deploy to the release environment, so no other branch can read these.
gh api -X PUT "repos/$repo/environments/release" --input - >/dev/null <<'JSON'
{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
JSON
if ! gh api "repos/$repo/environments/release/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main; then
    gh api -X POST "repos/$repo/environments/release/deployment-branch-policies" -f name=main -f type=branch >/dev/null
fi
# Values go through stdin so they never appear in the process list.
set_secret() { printf '%s' "$2" | gh secret set "$1" --repo "$repo" --env release; }
set_secret MACOS_CERT_P12 "$(base64 -i "$work/cert.p12")"
set_secret MACOS_CERT_PASSWORD "$p12_password"
set_secret MACOS_SIGN_IDENTITY "$identity"
set_secret APPLE_TEAM_ID "$team"
set_secret APPLE_ID "$apple_id"
set_secret APPLE_APP_PASSWORD "$app_password"
gh workflow run release.yml --repo "$repo" --ref main
echo "Done. A signed, notarized release of main is building now, and every merge to main publishes one."
