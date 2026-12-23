use tao::window::WindowBuilder;
use wry::WebViewBuilder;
type Error = Box<dyn std::error::Error>;

// Preserve the old origin so saved connections survive the brand change.
// WebView2 translates Wry's custom scheme before calling the navigation handler.
pub fn allowed(url: &str, windows: bool) -> bool {
    url == if windows {
        "https://strata.localhost/"
    } else {
        "strata://localhost/"
    }
}

#[cfg(target_os = "macos")]
fn controls() -> tao::dpi::LogicalPosition<f64> {
    tao::dpi::LogicalPosition::new(15., 25.)
}

#[cfg(target_os = "macos")]
pub fn window(builder: WindowBuilder) -> Result<WindowBuilder, Error> {
    use tao::platform::macos::WindowBuilderExtMacOS;
    Ok(builder
        .with_title_hidden(true)
        .with_titlebar_transparent(true)
        .with_fullsize_content_view(true)
        .with_traffic_light_inset(controls()))
}

#[cfg(windows)]
pub fn window(builder: WindowBuilder) -> Result<WindowBuilder, Error> {
    use tao::{platform::windows::WindowBuilderExtWindows, window::Icon};
    let icon = Icon::from_rgba(include_bytes!("../windows/window.rgba").to_vec(), 64, 64)?;
    Ok(builder
        .with_window_icon(Some(icon.clone()))
        .with_taskbar_icon(Some(icon)))
}

#[cfg(windows)]
pub fn web_context() -> Result<wry::WebContext, Error> {
    let root = std::env::var_os("LOCALAPPDATA").ok_or("Local app data directory unavailable.")?;
    let dir = std::path::PathBuf::from(root)
        .join("QueryDeck")
        .join("WebView2");
    if !dir.is_absolute() {
        return Err("Invalid local app data directory.".into());
    }
    std::fs::create_dir_all(&dir)?;
    Ok(wry::WebContext::new(Some(dir)))
}
#[cfg(windows)]
pub fn configure(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
    use wry::WebViewBuilderExtWindows;
    let builder = builder
        .with_https_scheme(true)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false);
    // Release builds look for newer GitHub releases. Development builds do not.
    if cfg!(debug_assertions) {
        builder
    } else {
        builder.with_initialization_script("window.queryDeckLocalUpdates = true;")
    }
}

// Windows installs are not replaced in place. Report the newer release and let
// the person download it from the releases page.
#[cfg(windows)]
pub fn probe_update() -> Result<serde_json::Value, String> {
    use crate::release_feed::{Platform, latest};
    Ok(latest(Platform::Windows)?
        .map(|release| serde_json::Value::String(release.version))
        .unwrap_or(serde_json::Value::Null))
}

#[cfg(windows)]
pub fn open_releases() -> Result<serde_json::Value, String> {
    std::process::Command::new("explorer.exe")
        .arg(crate::release_feed::RELEASES_PAGE)
        .spawn()
        .map_err(|e| format!("Could not open the download page. {e}"))?;
    Ok(serde_json::Value::Null)
}

#[cfg(target_os = "macos")]
pub fn configure(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
    use wry::WebViewBuilderExtDarwin;
    let builder = builder.with_traffic_light_inset(controls());
    if installed_app().is_ok() {
        builder.with_initialization_script("window.queryDeckLocalUpdates = true;")
    } else {
        builder
    }
}

#[cfg(target_os = "macos")]
/// The menu bar, and the id of its Quit item. Quit is a plain item so the
/// app can check for unfinished work before exiting.
pub fn menu() -> Result<(muda::Menu, muda::MenuId), Error> {
    use muda::{
        Menu, MenuItem, PredefinedMenuItem as Item, Submenu,
        accelerator::{Accelerator, Code, Modifiers},
    };
    let quit = MenuItem::new(
        "Quit QueryDeck",
        true,
        Some(Accelerator::new(Modifiers::META, Code::KeyQ)),
    );
    // Close Window is left out: Cmd+W closes the current tab instead.
    let window = Submenu::with_items(
        "Window",
        true,
        &[
            &Item::minimize(None),
            &Item::maximize(None),
            &Item::fullscreen(None),
            &Item::separator(),
            &Item::bring_all_to_front(None),
        ],
    )?;
    let menu = Menu::with_items(&[
        &Submenu::with_items(
            "QueryDeck",
            true,
            &[
                &Item::hide(None),
                &Item::hide_others(None),
                &Item::show_all(None),
                &Item::separator(),
                &quit,
            ],
        )?,
        &Submenu::with_items(
            "Edit",
            true,
            &[
                &Item::undo(None),
                &Item::redo(None),
                &Item::cut(None),
                &Item::copy(None),
                &Item::paste(None),
                &Item::select_all(None),
            ],
        )?,
        &window,
    ])?;
    menu.init_for_nsapp();
    window.set_as_windows_menu_for_nsapp();

    Ok((menu, quit.id().clone()))
}

#[cfg(target_os = "macos")]
fn installed_app() -> Result<std::path::PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    exe.ancestors()
        .nth(3)
        .filter(|p| p.extension().is_some_and(|s| s == "app"))
        .map(std::path::Path::to_owned)
        .ok_or_else(|| "Open the packaged QueryDeck app to check an update.".into())
}

#[cfg(any(target_os = "macos", test))]
fn staged_app(app: &std::path::Path) -> std::path::PathBuf {
    app.with_file_name("QueryDeck Update.app")
}

#[cfg(any(target_os = "macos", test))]
fn verified_version(version: &str, expected: Option<&str>) -> Result<String, String> {
    if version.is_empty() || expected.is_some_and(|value| version != value) {
        return Err("The selected release changed. Check the update again.".into());
    }
    Ok(version.to_owned())
}

// The shipped helper validates the signatures, architecture, bundle identity
// and version ordering. Discovery can only inspect one fixed sibling.
#[cfg(target_os = "macos")]
fn check_version(
    app: &std::path::Path,
    candidate: &std::path::Path,
    expected: Option<&str>,
) -> Result<String, String> {
    let check = std::process::Command::new("/bin/bash")
        .arg(app.join("Contents/Resources/update.sh"))
        .arg(app)
        .arg(candidate)
        .arg("--check-version")
        .output()
        .map_err(|e| e.to_string())?;
    if !check.status.success() {
        return Err(String::from_utf8_lossy(&check.stderr).trim().to_owned());
    }
    verified_version(String::from_utf8_lossy(&check.stdout).trim(), expected)
}

// Serializes discovery with installs so a background check never replaces a
// cached build that the install helper is about to copy.
#[cfg(target_os = "macos")]
static PROBE: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[cfg(target_os = "macos")]
static UPDATE_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// A fixed sibling still wins, so a release can be installed by hand. Otherwise
// the newest GitHub release is downloaded into one fixed cache slot.
#[cfg(target_os = "macos")]
fn update_candidate(app: &std::path::Path) -> Result<std::path::PathBuf, String> {
    let sibling = staged_app(app);
    match std::fs::symlink_metadata(&sibling) {
        Ok(meta) if meta.is_dir() => Ok(sibling),
        _ => Ok(download_dir()?.join("QueryDeck.app")),
    }
}

#[cfg(target_os = "macos")]
fn download_dir() -> Result<std::path::PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("Home folder unavailable.")?;
    let dir = std::path::PathBuf::from(home).join("Library/Caches/local.strata.desktop/Update");
    if !dir.is_absolute() {
        return Err("Invalid cache folder.".into());
    }
    Ok(dir)
}

// Only Developer ID installs can accept updates. Skip the download otherwise.
#[cfg(target_os = "macos")]
fn has_developer_team(app: &std::path::Path) -> bool {
    std::process::Command::new("/usr/bin/codesign")
        .arg("-dv")
        .arg(app)
        .output()
        .ok()
        .and_then(|out| {
            String::from_utf8_lossy(&out.stderr)
                .lines()
                .find_map(|l| l.strip_prefix("TeamIdentifier=").map(str::to_owned))
        })
        .is_some_and(|team| team.len() == 10 && team.bytes().all(|b| b.is_ascii_alphanumeric()))
}

#[cfg(target_os = "macos")]
fn clear_dir(dir: &std::path::Path) -> Result<(), String> {
    match std::fs::symlink_metadata(dir) {
        Ok(meta) if meta.file_type().is_symlink() || meta.is_file() => std::fs::remove_file(dir),
        Ok(_) => std::fs::remove_dir_all(dir),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
    .map_err(|e| format!("Cannot clear the update cache. {e}"))
}

#[cfg(target_os = "macos")]
fn download_release(release: &crate::release_feed::Release) -> Result<std::path::PathBuf, String> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = download_dir()?;
    clear_dir(&dir)?;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .map_err(|e| format!("Cannot create the update cache. {e}"))?;
    let archive = dir.join("download.zip");
    let extracted = dir.join("extracted");
    crate::release_feed::download(release, &archive)?;
    let unpacked = std::process::Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(&archive)
        .arg(&extracted)
        .status()
        .map_err(|e| e.to_string())?;
    if !unpacked.success() {
        let _ = clear_dir(&dir);
        return Err("The downloaded update could not be opened.".into());
    }
    let app = dir.join("QueryDeck.app");
    std::fs::rename(extracted.join("QueryDeck.app"), &app)
        .map_err(|_| "The downloaded update does not contain QueryDeck.app.".to_owned())?;
    let _ = std::fs::remove_file(&archive);
    let _ = clear_dir(&extracted);
    Ok(app)
}

#[cfg(target_os = "macos")]
pub fn probe_update() -> Result<serde_json::Value, String> {
    let _one_at_a_time = PROBE.lock().unwrap_or_else(|e| e.into_inner());
    let app = installed_app()?;
    let candidate = staged_app(&app);
    match std::fs::symlink_metadata(&candidate) {
        Ok(meta) if meta.is_dir() && candidate != app => {
            return check_version(&app, &candidate, None).map(serde_json::Value::String);
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Cannot check the local update folder. {e}")),
    }
    if !has_developer_team(&app) {
        return Ok(serde_json::Value::Null);
    }
    if UPDATE_PENDING.load(std::sync::atomic::Ordering::Acquire) {
        return Ok(serde_json::Value::Null);
    }
    let Some(release) = crate::release_feed::latest(crate::release_feed::Platform::MacOs)? else {
        // Nothing newer: drop any cached build from an update already installed.
        set_ready(None);
        clear_dir(&download_dir()?)?;
        return Ok(serde_json::Value::Null);
    };
    let cached = download_dir()?.join("QueryDeck.app");
    if let Ok(version) = check_version(&app, &cached, Some(&release.version)) {
        set_ready(Some(version.clone()));
        return Ok(serde_json::Value::String(version));
    }
    set_ready(None);
    let downloaded = download_release(&release)?;
    let version = check_version(&app, &downloaded, Some(&release.version))?;
    set_ready(Some(version.clone()));
    Ok(serde_json::Value::String(version))
}

// The downloaded release that passed verification and installs on quit.
#[cfg(target_os = "macos")]
static READY: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn set_ready(version: Option<String>) {
    *READY.lock().unwrap_or_else(|e| e.into_inner()) = version;
}

/// Call once while quitting. Hands a verified download to the shipped helper,
/// which waits for this process to exit and verifies the build again before
/// replacing the app. A running check or a manual install takes precedence.
#[cfg(target_os = "macos")]
pub fn install_on_quit() {
    use std::process::{Command, Stdio};
    let Ok(_no_probe) = PROBE.try_lock() else {
        return;
    };
    if UPDATE_PENDING.load(std::sync::atomic::Ordering::Acquire) {
        return;
    }
    let ready = READY.lock().unwrap_or_else(|e| e.into_inner()).take();
    let (Some(version), Ok(app), Ok(dir)) = (ready, installed_app(), download_dir()) else {
        return;
    };
    let started = Command::new("/bin/bash")
        .arg(app.join("Contents/Resources/update.sh"))
        .arg(&app)
        .arg(dir.join("QueryDeck.app"))
        .arg("--quiet-after-quit")
        .arg(std::process::id().to_string())
        .env("QUERYDECK_EXPECTED_VERSION", version)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    if let Err(e) = started {
        eprintln!("Could not start the update helper: {e}");
    }
}

#[cfg(target_os = "macos")]
pub fn open_releases() -> Result<serde_json::Value, String> {
    std::process::Command::new("/usr/bin/open")
        .arg(crate::release_feed::RELEASES_PAGE)
        .spawn()
        .map_err(|e| format!("Could not open the download page. {e}"))?;
    Ok(serde_json::Value::Null)
}

#[cfg(target_os = "macos")]
pub fn check_update(expected: Option<&str>) -> Result<serde_json::Value, String> {
    use std::{process::Command, sync::atomic::Ordering};
    static PENDING: &std::sync::atomic::AtomicBool = &UPDATE_PENDING;
    // Never block the window thread on a running download.
    let _no_probe = match PROBE.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            return Err("QueryDeck is checking for updates. Try again in a moment.".into());
        }
    };
    if PENDING.load(Ordering::Acquire) {
        return Err("An update is already waiting for QueryDeck to quit.".into());
    }
    let app = installed_app()?;
    let candidate = if expected.is_some() {
        update_candidate(&app)?
    } else {
        let Some(picked) = rfd::FileDialog::new()
            .set_title("Choose a newer QueryDeck app")
            .add_filter("Application", &["app"])
            .pick_file()
        else {
            return Ok(serde_json::Value::Null);
        };
        picked
    };
    let version = check_version(&app, &candidate, expected)?;
    if !confirm_update(&version) {
        return Ok(serde_json::Value::Null);
    }
    let mut helper = Command::new("/bin/bash")
        .arg(app.join("Contents/Resources/update.sh"))
        .arg(app)
        .arg(candidate)
        .arg("--after-quit")
        .arg(std::process::id().to_string())
        .env("QUERYDECK_EXPECTED_VERSION", version)
        .spawn()
        .map_err(|e| e.to_string())?;
    PENDING.store(true, Ordering::Release);
    std::thread::spawn(move || {
        if let Err(e) = helper.wait() {
            eprintln!("Update helper failed: {e}");
        }
        PENDING.store(false, Ordering::Release);
    });
    Ok(serde_json::Value::String(
        "Update ready. Quit within two minutes and wait for confirmation before reopening.".into(),
    ))
}

#[cfg(target_os = "macos")]
fn confirm_update(version: &str) -> bool {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
    let action = "Install after quit".to_owned();
    let prompt = format!(
        "Verified QueryDeck {version} for this Mac.\n\nSave your work and quit within two minutes to install. Wait for the result before reopening. A backup of this version will be kept."
    );
    let decision = MessageDialog::new()
        .set_title("Update QueryDeck?")
        .set_description(prompt)
        .set_buttons(MessageButtons::OkCancelCustom(
            action.clone(),
            "Cancel".into(),
        ))
        .show();
    decision == MessageDialogResult::Custom(action)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_uses_only_a_fixed_sibling() {
        use std::path::Path;
        let app = Path::new("/Local Apps/QueryDeck.app");
        assert_eq!(
            staged_app(app),
            Path::new("/Local Apps/QueryDeck Update.app")
        );
    }

    #[test]
    fn local_update_must_still_match_the_displayed_release() {
        assert_eq!(verified_version("1.0.1", None).unwrap(), "1.0.1");
        assert!(verified_version("1.0.1", Some("1.0.1")).is_ok());
        assert!(verified_version("1.0.2", Some("1.0.1")).is_err());
        assert!(verified_version("", None).is_err());
    }
    #[test]
    fn navigation_only_accepts_the_platform_specific_local_origin() {
        assert!(allowed("https://strata.localhost/", true));
        assert!(allowed("strata://localhost/", false));
        for uri in [
            "https://strata.localhost.example/",
            "http://strata.localhost/",
            "https://strata.localhost/other",
            "file:///index.html",
        ] {
            assert!(!allowed(uri, true));
            assert!(!allowed(uri, false));
        }
    }
}
