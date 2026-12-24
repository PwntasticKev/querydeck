// Release discovery against the public GitHub repository.
//
// The repository, tag format and asset names are fixed at build time. Nothing
// from the network or the WebView chooses which URL is fetched. Downloaded
// macOS builds are still verified by the shipped update helper (Developer ID
// team, bundle identifier, architecture and version order) before install.
use std::path::Path;

pub const REPO: &str = "PwntasticKev/querydeck";
const API_LATEST: &str = "https://api.github.com/repos/PwntasticKev/querydeck/releases/latest";
pub const RELEASES_PAGE: &str = "https://github.com/PwntasticKev/querydeck/releases/latest";
const MAX_METADATA_BYTES: &str = "1048576";
const MAX_DOWNLOAD_BYTES: &str = "314572800";
const NOT_FOUND: &str = "not found";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MacOs,
    #[cfg_attr(not(windows), allow(dead_code))]
    Windows,
}

impl Platform {
    pub fn asset_name(self, version: &str) -> String {
        match self {
            Platform::MacOs => format!("QueryDeck-{version}-macos.zip"),
            Platform::Windows => format!("QueryDeck-{version}-windows-x64.zip"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub asset_url: String,
}

/// Same rule as macos/update.sh: three numeric parts, no leading zeros,
/// at most five digits each.
pub fn parse_version(text: &str) -> Option<[u32; 3]> {
    let mut parts = [0u32; 3];
    let mut fields = text.split('.');
    for slot in &mut parts {
        let field = fields.next()?;
        let digits_ok = !field.is_empty()
            && field.len() <= 5
            && field.bytes().all(|b| b.is_ascii_digit())
            && (field == "0" || !field.starts_with('0'));
        if !digits_ok {
            return None;
        }
        *slot = field.parse().ok()?;
    }
    fields.next().is_none().then_some(parts)
}

pub fn is_newer(current: &str, candidate: &str) -> bool {
    matches!(
        (parse_version(current), parse_version(candidate)),
        (Some(old), Some(new)) if new > old
    )
}

/// Reads the GitHub "latest release" payload. Returns None when there is no
/// newer stable release with an asset for this platform.
pub fn parse_latest(
    body: &str,
    current: &str,
    platform: Platform,
) -> Result<Option<Release>, String> {
    let json: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "The release feed returned invalid data.")?;
    if json["draft"].as_bool() != Some(false) || json["prerelease"].as_bool() != Some(false) {
        return Ok(None);
    }
    let Some(version) = json["tag_name"].as_str().and_then(|t| t.strip_prefix('v')) else {
        return Ok(None);
    };
    if parse_version(version).is_none() || !is_newer(current, version) {
        return Ok(None);
    }
    let wanted = platform.asset_name(version);
    let listed = json["assets"]
        .as_array()
        .is_some_and(|assets| assets.iter().any(|a| a["name"].as_str() == Some(&wanted)));
    if !listed {
        return Ok(None);
    }
    Ok(Some(Release {
        version: version.to_owned(),
        asset_url: format!("https://github.com/{REPO}/releases/download/v{version}/{wanted}"),
    }))
}

pub fn latest(platform: Platform) -> Result<Option<Release>, String> {
    // 404 means no published release yet. That is not an error for the person.
    let Some(body) = curl(API_LATEST, MAX_METADATA_BYTES, None)
        .map(Some)
        .or_else(|e| if e == NOT_FOUND { Ok(None) } else { Err(e) })?
    else {
        return Ok(None);
    };
    parse_latest(
        &String::from_utf8_lossy(&body),
        env!("CARGO_PKG_VERSION"),
        platform,
    )
}

#[cfg(target_os = "macos")]
pub fn download(release: &Release, destination: &Path) -> Result<(), String> {
    curl(&release.asset_url, MAX_DOWNLOAD_BYTES, Some(destination)).map(|_| ())
}

fn curl_path() -> std::path::PathBuf {
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        std::path::PathBuf::from(root)
            .join("System32")
            .join("curl.exe")
    }
    #[cfg(not(windows))]
    {
        std::path::PathBuf::from("/usr/bin/curl")
    }
}

fn curl(url: &str, max_bytes: &str, output: Option<&Path>) -> Result<Vec<u8>, String> {
    let mut command = std::process::Command::new(curl_path());
    command
        .args(["--proto", "=https", "--proto-redir", "=https", "--tlsv1.2"])
        .args(["--fail", "--silent", "--show-error", "--location"])
        .args(["--connect-timeout", "10", "--max-time", "300"])
        .args(["--max-filesize", max_bytes])
        .args(["--header", "Accept: application/vnd.github+json"])
        .args([
            "--user-agent",
            concat!("QueryDeck/", env!("CARGO_PKG_VERSION")),
        ]);
    if let Some(path) = output {
        command.arg("--output").arg(path);
    }
    command.arg(url);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let result = command
        .output()
        .map_err(|e| format!("Could not start the update check. {e}"))?;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        if result.status.code() == Some(22) && stderr.contains("404") {
            return Err(NOT_FOUND.into());
        }
        eprintln!(
            "Release request failed: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        );
        return Err("Could not reach GitHub to check for updates. Try again later.".into());
    }
    Ok(result.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(tag: &str, assets: &[&str]) -> String {
        serde_json::json!({
            "tag_name": tag,
            "draft": false,
            "prerelease": false,
            "assets": assets.iter().map(|n| serde_json::json!({"name": n})).collect::<Vec<_>>(),
        })
        .to_string()
    }

    #[test]
    fn versions_follow_the_update_helper_rules() {
        assert_eq!(parse_version("0.4.12"), Some([0, 4, 12]));
        for bad in [
            "",
            "1.2",
            "1.2.3.4",
            "01.2.3",
            "1.2.x",
            "1.2.-3",
            "123456.0.0",
            "v1.2.3",
        ] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
        assert!(is_newer("0.4.9", "0.4.10"));
        assert!(is_newer("0.4.10", "0.5.0"));
        assert!(!is_newer("0.4.10", "0.4.10"));
        assert!(!is_newer("0.5.0", "0.4.99"));
    }

    #[test]
    fn newer_release_maps_to_a_fixed_github_url() {
        let body = feed("v0.4.7", &["QueryDeck-0.4.7-macos.zip", "SHA256SUMS.txt"]);
        let release = parse_latest(&body, "0.4.0", Platform::MacOs)
            .unwrap()
            .unwrap();
        assert_eq!(release.version, "0.4.7");
        assert_eq!(
            release.asset_url,
            "https://github.com/PwntasticKev/querydeck/releases/download/v0.4.7/QueryDeck-0.4.7-macos.zip"
        );
    }

    #[test]
    fn ignores_same_older_drafts_prereleases_and_missing_assets() {
        let mac = Platform::MacOs;
        let current = feed("v0.4.0", &["QueryDeck-0.4.0-macos.zip"]);
        assert_eq!(parse_latest(&current, "0.4.0", mac).unwrap(), None);
        let older = feed("v0.3.9", &["QueryDeck-0.3.9-macos.zip"]);
        assert_eq!(parse_latest(&older, "0.4.0", mac).unwrap(), None);
        let other = feed("v0.4.1", &["QueryDeck-0.4.1-windows-x64.zip"]);
        assert_eq!(parse_latest(&other, "0.4.0", mac).unwrap(), None);
        let odd_tag = feed("0.4.1", &["QueryDeck-0.4.1-macos.zip"]);
        assert_eq!(parse_latest(&odd_tag, "0.4.0", mac).unwrap(), None);
        let traversal = feed("v0.4.1/../../x", &["QueryDeck-0.4.1-macos.zip"]);
        assert_eq!(parse_latest(&traversal, "0.4.0", mac).unwrap(), None);
        let mut pre: serde_json::Value =
            serde_json::from_str(&feed("v0.4.1", &["QueryDeck-0.4.1-macos.zip"])).unwrap();
        pre["prerelease"] = true.into();
        assert_eq!(parse_latest(&pre.to_string(), "0.4.0", mac).unwrap(), None);
        assert!(parse_latest("not json", "0.4.0", mac).is_err());
    }

    #[test]
    fn windows_uses_its_own_asset() {
        let body = feed("v1.0.0", &["QueryDeck-1.0.0-windows-x64.zip"]);
        let release = parse_latest(&body, "0.4.0", Platform::Windows)
            .unwrap()
            .unwrap();
        assert!(
            release
                .asset_url
                .ends_with("/v1.0.0/QueryDeck-1.0.0-windows-x64.zip")
        );
    }
}
