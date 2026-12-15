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
    builder
        .with_https_scheme(true)
        .with_browser_accelerator_keys(false)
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
pub fn menu() -> Result<muda::Menu, Error> {
    use muda::{Menu, PredefinedMenuItem as Item, Submenu};
    let menu = Menu::with_items(&[
        &Submenu::with_items("QueryDeck", true, &[&Item::hide(None), &Item::quit(None)])?,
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
    ])?;
    menu.init_for_nsapp();

    Ok(menu)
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

#[cfg(target_os = "macos")]
pub fn probe_update() -> Result<serde_json::Value, String> {
    let app = installed_app()?;
    let candidate = staged_app(&app);
    match std::fs::symlink_metadata(&candidate) {
        Ok(meta) if meta.is_dir() && candidate != app => {
            check_version(&app, &candidate, None).map(serde_json::Value::String)
        }
        Ok(_) => Ok(serde_json::Value::Null),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::Value::Null),
        Err(e) => Err(format!("Cannot check the local update folder. {e}")),
    }
}

#[cfg(target_os = "macos")]
pub fn check_update(expected: Option<&str>) -> Result<serde_json::Value, String> {
    use std::{
        process::Command,
        sync::atomic::{AtomicBool, Ordering},
    };
    static PENDING: AtomicBool = AtomicBool::new(false);
    if PENDING.load(Ordering::Acquire) {
        return Err("An update is already waiting for QueryDeck to quit.".into());
    }
    let app = installed_app()?;
    let candidate = if expected.is_some() {
        staged_app(&app)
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
