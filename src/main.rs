#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod desktop;
mod release_feed;
mod scripts;
mod window_state;
use querydeck::bridge::Bridge;
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;

use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Theme, Window, WindowBuilder},
};
use wry::WebViewBuilder;
/// Applies the remembered window size, and its position when that still
/// lands on a connected display.
fn restore_frame(
    builder: WindowBuilder,
    events: &tao::event_loop::EventLoop<Message>,
) -> WindowBuilder {
    let Some(frame) = window_state::load() else {
        return builder;
    };
    // The full list can come back empty this early on macOS; the primary
    // display is always known, so it is always included.
    let displays: Vec<window_state::Area> = events
        .available_monitors()
        .chain(events.primary_monitor())
        .map(|m| {
            let scale = m.scale_factor();
            let (at, size) = (m.position(), m.size());
            window_state::Area {
                x: at.x as f64 / scale,
                y: at.y as f64 / scale,
                width: size.width as f64 / scale,
                height: size.height as f64 / scale,
            }
        })
        .collect();
    let builder = builder
        .with_inner_size(LogicalSize::new(frame.width, frame.height))
        .with_maximized(frame.maximized);
    if frame.reachable(&displays) {
        builder.with_position(LogicalPosition::new(frame.x, frame.y))
    } else {
        builder
    }
}

/// The window's size and place, unless it is maximized, full screen or
/// minimized, where its frame says nothing about where it should reopen.
fn current_frame(window: &Window) -> Option<window_state::Frame> {
    if window.is_maximized() || window.is_minimized() || window.fullscreen().is_some() {
        return None;
    }
    let scale = window.scale_factor();
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().to_logical::<f64>(scale);
    Some(window_state::Frame {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

fn main() {
    // When ssh runs QueryDeck to answer a password prompt, answer and exit.
    querydeck::ssh::askpass::run_if_requested();
    if let Err(error) = launch() {
        eprintln!("QueryDeck startup failed: {error}");
        #[cfg(windows)]
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("QueryDeck could not start")
            .set_description(format!("Check that Microsoft Edge WebView2 is available and your local app data folder is writable.\n\n{error}"))
            .show();
        std::process::exit(1);
    }
}

/// Connections with passwords in the system's store, plus any waiting to be
/// imported.
fn connections() -> Bridge {
    Bridge::default()
        .saving_in(std::sync::Arc::new(querydeck::logins::System))
        .importing(window_state::app_file(querydeck::import::FILE))
}

fn launch() -> Result<(), Box<dyn std::error::Error>> {
    let events = EventLoopBuilder::<Message>::with_user_event().build();
    let builder = restore_frame(
        WindowBuilder::new()
            .with_title("QueryDeck")
            .with_inner_size(LogicalSize::new(1350., 850.))
            .with_min_inner_size(LogicalSize::new(
                window_state::MIN_WIDTH,
                window_state::MIN_HEIGHT,
            )),
        &events,
    );
    let window = desktop::window(builder)?.build(&events)?;
    let proxy = events.create_proxy();
    #[cfg(target_os = "macos")]
    let _menu = {
        let (menu, quit) = desktop::menu()?;
        let asks = proxy.clone();
        muda::MenuEvent::set_event_handler(Some(move |event: muda::MenuEvent| {
            if event.id == quit {
                let _ = asks.send_event(Message::AskQuit);
            }
        }));
        menu
    };
    let closer = proxy.clone();
    let host_bridge = std::rc::Rc::new(RefCell::new(connections()));
    let bridge = host_bridge.clone();
    let responses = proxy.clone();
    let window = std::rc::Rc::new(window);
    let chrome = window.clone();
    let framed = window.clone();
    // The last size and place the window had while neither maximized nor
    // full screen, so un-maximizing after a restart returns there.
    let mut normal = current_frame(&window);
    // Set while the page decides whether quitting would lose work. A second
    // request in that time quits anyway, so a stuck page cannot trap you.
    let mut asking = false;
    #[cfg(windows)]
    let mut context = desktop::web_context()?;
    #[cfg(windows)]
    let builder = WebViewBuilder::new_with_web_context(&mut context);
    #[cfg(not(windows))]
    let builder = WebViewBuilder::new();
    // Paint the theme's base colour before the page loads, so a dark Mac
    // never flashes a white window at launch.
    let base = match window.theme() {
        Theme::Dark => (26, 27, 31, 255),
        _ => (255, 255, 255, 255),
    };
    let view = desktop::configure(builder)
        .with_background_color(base)
        .with_general_autofill_enabled(false)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_custom_protocol("strata".into(), |_, request| {
            let (mime, body): (&str, &[u8]) = match request.uri().path() {
                "/app.js" => ("text/javascript", include_bytes!("../dist/app.js")),
                "/app.css" => ("text/css", include_bytes!("../dist/app.css")),
                _ => ("text/html", include_bytes!("../ui/index.html")),
            };
            wry::http::Response::builder()
                .header("Content-Type", mime)
                .body(body.into())
                .unwrap()
        })
        .with_navigation_handler(|url| desktop::allowed(&url, cfg!(windows)))
        .with_url("strata://localhost/")
        .with_ipc_handler(move |req| {
            let p = proxy.clone();
            let msg = serde_json::from_str::<Value>(req.body()).unwrap_or_default();
            // Start the drag while AppKit still holds the original mouse event.
            match msg["op"].as_str() {
                Some("dragWindow") => {
                    if let Err(error) = chrome.drag_window() {
                        eprintln!("Window drag failed: {error}");
                    }
                    return;
                }
                Some(op @ ("quit" | "stay")) => {
                    let _ = p.send_event(Message::Quit(op == "quit"));
                    return;
                }
                Some("zoomWindow") => {
                    if chrome.fullscreen().is_none() {
                        chrome.set_maximized(!chrome.is_maximized());
                    }
                    return;
                }
                #[cfg(any(target_os = "macos", windows))]
                Some("probeupdate") => {
                    // Signature verification may be slow. Keep automatic
                    // discovery off both the window and connection threads.
                    std::thread::spawn(move || {
                        let reply = match desktop::probe_update() {
                            Ok(data) => json!({"id":msg["id"],"data":data}),
                            Err(error) => json!({"id":msg["id"],"error":error}),
                        };
                        let _ = p.send_event(Message::Reply(reply));
                    });
                    return;
                }
                _ => {}
            }
            if matches!(
                msg["op"].as_str(),
                Some(
                    "openscript"
                        | "savescript"
                        | "exporttable"
                        | "exportquery"
                        | "export"
                        | "pick"
                        | "checkupdate"
                        | "applyupdate"
                        | "openreleases"
                )
            ) {
                let _ = p.send_event(Message::Dialog(msg));
                return;
            }
            bridge.borrow_mut().dispatch(req.body(), move |result| {
                // Serialize large result grids on the connection worker, before
                // handing off to the native event loop.
                let _ = p.send_event(Message::Script(format!("window.receive({result})")));
            })
        })
        .build(window.as_ref())?;
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let _ = closer.send_event(Message::AskQuit);
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                ..
            } => {
                if let Some(frame) = current_frame(&framed) {
                    normal = Some(frame);
                }
            }
            // The loop exits the process without dropping open sessions,
            // so stop their SSH tunnels here.
            Event::LoopDestroyed => {
                if let Some(frame) = normal {
                    window_state::save(&window_state::Frame {
                        maximized: framed.is_maximized(),
                        ..frame
                    });
                }
                querydeck::ssh::shutdown();
                querydeck::export::shutdown();
                #[cfg(target_os = "macos")]
                desktop::install_on_quit();
            }
            Event::UserEvent(message) => {
                // Blocking dialogs must run outside the WebView2 callback.
                let v = match message {
                    Message::AskQuit if asking => return *flow = ControlFlow::Exit,
                    Message::AskQuit => {
                        asking = true;
                        return evaluate(
                            &view,
                            "window.requestQuit ? window.requestQuit() : window.ipc.postMessage('{\"op\":\"quit\"}')",
                        );
                    }
                    Message::Quit(true) => return *flow = ControlFlow::Exit,
                    Message::Quit(false) => return asking = false,
                    Message::Script(script) => return evaluate(&view, &script),
                    Message::Reply(v) => v,
                    Message::Dialog(request)
                        if matches!(
                            request["op"].as_str(),
                            Some("exporttable" | "exportquery")
                        ) =>
                    {
                        match export_destination(&request) {
                            Ok(None) => json!({"id":request["id"],"data":null}),
                            Err(error) => json!({"id":request["id"],"error":error}),
                            Ok(Some(path)) => {
                                let proxy = responses.clone();
                                host_bridge.borrow_mut().dispatch_with_destination(
                                    &request.to_string(),
                                    Some(path),
                                    move |v| {
                                        let _ = proxy.send_event(Message::Reply(v));
                                    },
                                );
                                return;
                            }
                        }
                    }
                    Message::Dialog(request) => match dialog(&request) {
                        Ok(data) => json!({"id":request["id"],"data":data}),
                        Err(error) => json!({"id":request["id"],"error":error}),
                    },
                };
                evaluate(&view, &format!("window.receive({v})"));
            }
            _ => {}
        }
    });
}

fn evaluate(view: &wry::WebView, script: &str) {
    if let Err(e) = view.evaluate_script(script) {
        eprintln!("{e}")
    }
}

enum Message {
    Script(String),
    Dialog(Value),
    Reply(Value),
    /// Someone asked to quit: the window's close button or Cmd+Q.
    AskQuit,
    /// The page's answer: true quits, false keeps the app open.
    Quit(bool),
}
/// Asks where to save an export. The page chooses only the format.
fn export_destination(request: &Value) -> Result<Option<std::path::PathBuf>, String> {
    let format = querydeck::ExportFormat::deserialize(&request["format"])
        .map_err(|_| "Choose an export format.")?;
    let name = if request["op"] == "exportquery" {
        "results"
    } else {
        "table"
    };
    let chosen = rfd::FileDialog::new()
        .add_filter(format.label(), &[format.extension()])
        .set_file_name(format!("{name}.{}", format.extension()))
        .save_file();
    match chosen {
        // The dialog asked about replacing this exact name, so do not
        // quietly write to another one.
        Some(path) if !querydeck::export::has_extension(&path, format) => {
            Err(format!("Use a .{} filename.", format.extension()))
        }
        chosen => Ok(chosen),
    }
}
fn dialog(msg: &Value) -> Result<Value, String> {
    match msg["op"].as_str() {
        Some("openscript" | "savescript") => scripts::choose(msg),
        Some("pick") => Ok(json!(rfd::FileDialog::new().pick_file())),
        Some("export") => {
            if let Some(path) = rfd::FileDialog::new()
                .set_file_name("results.csv")
                .save_file()
            {
                std::fs::write(path, msg["csv"].as_str().ok_or("Missing CSV data.")?)
                    .map_err(|e| e.to_string())?;
            }
            Ok(Value::Null)
        }
        #[cfg(target_os = "macos")]
        Some("checkupdate") => desktop::check_update(None),
        #[cfg(target_os = "macos")]
        Some("applyupdate") => {
            let version = msg["version"].as_str().ok_or("Missing update version.")?;
            desktop::check_update(Some(version))
        }
        #[cfg(any(target_os = "macos", windows))]
        Some("openreleases") => desktop::open_releases(),
        _ => Err("Unavailable on this platform.".into()),
    }
}
