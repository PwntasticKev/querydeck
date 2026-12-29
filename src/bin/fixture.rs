// Line-oriented harness for the same IPC handler used by the desktop app.
use std::io::{self, BufRead};
fn main() {
    querydeck::ssh::askpass::run_if_requested();
    let folder = std::env::var_os("QUERYDECK_EXPORT_DIR").map(std::path::PathBuf::from);
    let mut bridge = querydeck::bridge::Bridge::default()
        .importing(std::env::var_os("QUERYDECK_IMPORT").map(std::path::PathBuf::from));
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        // Stands in for the save dialog: the folder comes from the test's
        // environment and never from a message.
        let path = folder
            .as_ref()
            .filter(|_| line.contains("\"op\":\"export"))
            .map(|folder| folder.join(export_name(&line)));
        bridge.dispatch_with_destination(&line, path, |v| println!("{v}"))
    }
    querydeck::ssh::shutdown();
}

fn export_name(line: &str) -> String {
    #[derive(serde::Deserialize)]
    struct Wanted {
        #[serde(default)]
        format: querydeck::ExportFormat,
    }
    let format =
        serde_json::from_str::<Wanted>(line).map_or_else(|_| Default::default(), |w| w.format);
    format!("export.{}", format.extension())
}
