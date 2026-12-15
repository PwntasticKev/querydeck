// Line-oriented harness for the same IPC handler used by the desktop app.
use std::io::{self, BufRead};
fn main() {
    let mut bridge = querydeck::bridge::Bridge::default();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        bridge.dispatch(&line, |v| println!("{v}"))
    }
}
