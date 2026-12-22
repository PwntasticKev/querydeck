#!/bin/bash
# Offline Developer ID release upgrade. Use --check for read-only inspection.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C
unset CDPATH
umask 077

fail_update() {
    printf '%s\n' "$1" >&2
    exit 1
}

newer_version() {
    local part='(0|[1-9][0-9]{0,4})' old new index
    local format="^$part\\.$part\\.$part$"
    [[ $1 =~ $format && $2 =~ $format ]] || return 1
    IFS=. read -r -a old <<< "$1"
    IFS=. read -r -a new <<< "$2"
    for index in 0 1 2; do
        if (( new[index] != old[index] )); then
            (( new[index] > old[index] ))
            return
        fi
    done
    return 1
}

bundle_path() {
    local path=${1%/}
    [[ ! -L $path ]] || fail_update "Choose the app itself. A symbolic link cannot be updated."
    [[ -d $path && $path == *.app ]] || fail_update "Choose an existing .app bundle."
    (cd -P -- "$path" && pwd -P)
}

release_info() {
    local bundle=$1 key=$2
    plutil -extract "$key" raw -expect string -o - "$bundle/Contents/Info.plist" 2>/dev/null ||
        fail_update "The app is missing required release information."
}

verify_bundle() {
    local app=$1 team=$2 requirement executable
    requirement='anchor apple generic and identifier "local.strata.desktop"'
    requirement+=' and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
    requirement+=' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
    requirement+=" and certificate leaf[subject.OU] = \"$team\""
    codesign --verify --deep --strict --all-architectures -R="$requirement" "$app" 2>/dev/null ||
        fail_update "Choose a valid QueryDeck release signed by the same Developer ID team."
    [[ $(release_info "$app" CFBundleIdentifier) == local.strata.desktop ]] ||
        fail_update "This package is for a different application."
    executable=$(release_info "$app" CFBundleExecutable)
    [[ $executable =~ ^[a-zA-Z0-9_-]+$ && -x "$app/Contents/MacOS/$executable" ]] ||
        fail_update "Invalid application executable."
    lipo "$app/Contents/MacOS/$executable" -verify_arch "$(uname -m)" >/dev/null 2>&1 ||
        fail_update "This build does not support this Mac's architecture."
}

verify_upgrade() {
    local installed=$1 candidate=$2 team old new
    team=$(codesign -dv "$installed" 2>&1 | sed -n 's/^TeamIdentifier=//p') ||
        fail_update "A signed installation is required. This copy cannot accept updates."
    [[ $team =~ ^[A-Z0-9]{10}$ ]] ||
        fail_update "This development copy cannot accept updates. Start with a Developer ID signed release."
    verify_bundle "$installed" "$team"
    verify_bundle "$candidate" "$team"
    old=$(release_info "$installed" CFBundleShortVersionString)
    new=$(release_info "$candidate" CFBundleShortVersionString)
    newer_version "$old" "$new" ||
        fail_update "Choose a newer stable release with a three-part numeric version."
    if [[ -n ${QUERYDECK_EXPECTED_VERSION:-} && $new != "$QUERYDECK_EXPECTED_VERSION" ]]; then
        fail_update "The selected release changed. Check the update again."
    fi
    if [[ ${3:-} == --check-version ]]; then
        printf '%s\n' "$new"
    else
        printf 'Verified QueryDeck %s for this Mac. The installed version is %s.\n' "$new" "$old"
    fi
}

# The stage and destination share a volume. Preserve the last working bundle
# if interrupted between renames, or if the incoming rename fails.
replace_staged() (
    installed=$1 stage=$2
    rollback() {
        if [[ -d "$stage/Previous.app" && ! -e $installed && ! -L $installed ]]; then
            if mv -h "$stage/Previous.app" "$installed"; then
                echo 'Update interrupted. Previous version restored.' >&2
            else
                echo "Restore the previous copy from $stage/Previous.app." >&2
            fi
        fi
    }
    trap rollback EXIT
    trap 'exit 1' INT HUP TERM
    mv -h "$installed" "$stage/Previous.app" || exit 1
    mv -h "$stage/Incoming.app" "$installed" || exit 1
    trap - EXIT
)

# Updates can arrive often, so keep only the backup made by this one. Removes
# nothing but real folders in the exact layout this helper creates.
prune_backups() {
    local parent=$1 keep=$2 old
    for old in "$parent"/.querydeck-update.????????; do
        [[ -d $old && ! -L $old && $old != "$keep" && -d "$old/Previous.app" ]] || continue
        rm -rf "$old" || echo "Could not remove the old backup at $old." >&2
    done
}

ensure_closed() {
    local path=$1 status
    [[ -f $path && -x /usr/sbin/lsof ]] ||
        fail_update "Unable to check whether QueryDeck is running."
    if /usr/sbin/lsof -t "$path" >/dev/null 2>&1; then
        fail_update "Save your work and quit QueryDeck before applying this update."
    else
        status=$?
        [[ $status == 1 ]] || fail_update "Could not check whether QueryDeck is running."
    fi
}

apply_upgrade() (
    installed=$1 candidate=$2
    parent=$(dirname "$installed")
    lock="$parent/.querydeck-updating"
    # A lock left by a crash or power loss must not block updates forever.
    find "$lock" -prune -type d -empty -mmin +60 -exec rmdir {} \; 2>/dev/null || true
    mkdir "$lock" 2>/dev/null || fail_update "Another update is running or this folder is not writable."
    trap 'rmdir "$lock"' EXIT
    stage=$(mktemp -d "$parent/.querydeck-update.XXXXXXXX")
    cleanup() {
        if [[ ! -e "$stage/Previous.app" ]]; then rm -rf "$stage"; fi
        rmdir "$lock"
    }
    trap cleanup EXIT
    trap 'exit 1' INT HUP TERM
    ditto "$candidate" "$stage/Incoming.app" || fail_update "Unable to stage the update."
    verify_upgrade "$installed" "$stage/Incoming.app"
    executable=$(release_info "$installed" CFBundleExecutable)
    ensure_closed "$installed/Contents/MacOS/$executable"
    replace_staged "$installed" "$stage"
    prune_backups "$parent" "$stage"
    printf 'Updated QueryDeck. Previous version saved at %s/Previous.app\n' "$stage"
)

update_main() {
    local installed candidate
    [[ $# == 2 || ( $# == 3 && ( $3 == --check || $3 == --check-version ) ) ]] ||
        fail_update "Usage: update.sh installed.app candidate.app [--check]"
    installed=$(bundle_path "$1")
    candidate=$(bundle_path "$2")
    [[ $installed != "$candidate" && $candidate != "$installed/"* && $installed != "$candidate/"* ]] ||
        fail_update "Choose a separate update bundle."
    if [[ $# == 3 ]]; then
        verify_upgrade "$installed" "$candidate" "$3"
    else
        verify_upgrade "$installed" "$candidate" >/dev/null
        apply_upgrade "$installed" "$candidate"
    fi
}

wait_for_quit() {
    local pid=$1 remaining=$2
    [[ $pid =~ ^[1-9][0-9]*$ ]] || fail_update "Invalid QueryDeck process."
    while kill -0 "$pid" 2>/dev/null; do
        (( remaining > 0 )) || fail_update "Update timed out. Quit within two minutes to apply an update."
        sleep 1
        remaining=$((remaining - 1))
    done
}

# Keep all paths out of the AppleScript source. Installation uses the same
# validation as the CLI, including a second check after copying to staging.
notify_after_quit() {
    local report
    if ! report=$(/bin/bash "$0" "$1" "$2" --wait-and-apply "$3" 2>&1); then
        report="QueryDeck update failed. $report"
    fi
    /usr/bin/osascript - "$report" <<'APPLESCRIPT'
on run args
    display dialog (item 1 of args) with title "QueryDeck update" buttons {"OK"} default button "OK"
end run
APPLESCRIPT
}

# Runs after a normal quit with a verified download. No dialog: the person did
# not ask for anything, and a failure is retried the next time they quit.
install_quietly() {
    local logs="$HOME/Library/Logs/QueryDeck" report status=0
    report=$(/bin/bash "$0" "$1" "$2" --wait-and-apply "$3" 2>&1) || status=$?
    mkdir -p "$logs"
    printf '%s exit=%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$status" "$report" > "$logs/update.log"
    return "$status"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    if [[ $# == 4 && $3 == --after-quit ]]; then
        notify_after_quit "$1" "$2" "$4"
    elif [[ $# == 4 && $3 == --quiet-after-quit ]]; then
        install_quietly "$1" "$2" "$4"
    elif [[ $# == 4 && $3 == --wait-and-apply ]]; then
        wait_for_quit "$4" 120
        update_main "$1" "$2"
    else
        update_main "$@"
    fi
fi
