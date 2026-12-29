//! Remembers the window's size, position and maximized state between runs.
//! Stored in logical pixels so a change of display scale keeps the layout.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const MIN_WIDTH: f64 = 640.;
pub const MIN_HEIGHT: f64 = 420.;
const FRAME: &str = "window.json";
const MAX_SIDE: f64 = 16_000.;
/// How much of the title bar must sit on a display to restore the position.
const GRIP: f64 = 80.;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

/// A display's work area in logical pixels.
#[derive(Clone, Copy, Debug)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    /// Rejects sizes nobody could have dragged the window to.
    pub fn parse(raw: &str) -> Option<Frame> {
        let frame: Frame = serde_json::from_str(raw).ok()?;
        let finite = [frame.x, frame.y, frame.width, frame.height]
            .iter()
            .all(|v| v.is_finite());
        let sized = (MIN_WIDTH..=MAX_SIDE).contains(&frame.width)
            && (MIN_HEIGHT..=MAX_SIDE).contains(&frame.height);
        (finite && sized).then_some(frame)
    }

    /// True when enough of the top edge is on some display to grab and move
    /// the window, so an unplugged monitor never strands it off screen.
    pub fn reachable(&self, displays: &[Area]) -> bool {
        displays.iter().any(|d| {
            let left = self.x.max(d.x);
            let right = (self.x + self.width).min(d.x + d.width);
            let top_inside = self.y >= d.y - 1. && self.y < d.y + d.height - GRIP / 2.;
            right - left >= GRIP && top_inside
        })
    }
}

/// A file in the folder where QueryDeck keeps its own state.
pub fn app_file(name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let root = std::env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
    });
    #[cfg(windows)]
    let root = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(any(target_os = "macos", windows)))]
    let root: Option<PathBuf> = None;
    let root = root.filter(|p| p.is_absolute())?;
    Some(root.join("QueryDeck").join(name))
}

pub fn load() -> Option<Frame> {
    Frame::parse(&std::fs::read_to_string(app_file(FRAME)?).ok()?)
}

/// Best effort: a read-only disk only costs the remembered size.
pub fn save(frame: &Frame) {
    let Some(path) = app_file(FRAME) else { return };
    let Some(dir) = path.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string(frame) {
        let temp = path.with_extension("json.tmp");
        if std::fs::write(&temp, json).is_ok() {
            let _ = std::fs::rename(&temp, &path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Area = Area {
        x: 0.,
        y: 0.,
        width: 1512.,
        height: 945.,
    };
    const RIGHT: Area = Area {
        x: 1512.,
        y: -200.,
        width: 2560.,
        height: 1440.,
    };
    fn frame(x: f64, y: f64) -> Frame {
        Frame {
            x,
            y,
            width: 1200.,
            height: 800.,
            maximized: false,
        }
    }

    #[test]
    fn parses_saved_frames_and_rejects_nonsense() {
        let ok = r#"{"x":10,"y":20,"width":1200,"height":800,"maximized":true}"#;
        assert_eq!(
            Frame::parse(ok),
            Some(Frame {
                x: 10.,
                y: 20.,
                width: 1200.,
                height: 800.,
                maximized: true
            })
        );
        // Older files without the flag still load.
        assert!(Frame::parse(r#"{"x":0,"y":0,"width":900,"height":600}"#).is_some());
        for bad in [
            "",
            "null",
            r#"{"x":0,"y":0,"width":20,"height":600}"#,
            r#"{"x":0,"y":0,"width":900,"height":99999}"#,
            r#"{"x":"a","y":0,"width":900,"height":600}"#,
        ] {
            assert_eq!(Frame::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn positions_must_leave_the_title_bar_on_a_display() {
        let both = [LAPTOP, RIGHT];
        assert!(frame(100., 50.).reachable(&[LAPTOP]));
        assert!(frame(2000., -100.).reachable(&both));
        // The external display was unplugged.
        assert!(!frame(2000., 100.).reachable(&[LAPTOP]));
        // Only a sliver hangs over the left edge.
        assert!(!frame(-1180., 50.).reachable(&[LAPTOP]));
        // Title bar above every display.
        assert!(!frame(100., -500.).reachable(&both));
        // Title bar below the bottom edge.
        assert!(!frame(100., 940.).reachable(&[LAPTOP]));
    }
}
