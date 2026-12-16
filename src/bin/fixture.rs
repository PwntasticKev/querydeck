// Line-oriented harness for the same IPC handler used by the desktop app.
use std::io::{self, BufRead};
fn main() {
    querydeck::ssh::askpass::run_if_requested();
    let mut bridge = querydeck::bridge::Bridge::default();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        bridge.dispatch(&line, |v| println!("{v}"))
    }
    querydeck::ssh::shutdown();
}
