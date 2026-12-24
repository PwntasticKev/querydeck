//! Stops a panic inside one connection from leaving its requests unanswered.
//!
//! A panic message can quote SQL or cell values, so only the place in the
//! source is kept. The standard hook, which prints the whole message, still
//! runs for panics anywhere else.
use std::{
    cell::{Cell, RefCell},
    panic::{self, AssertUnwindSafe, Location},
    sync::Once,
};

thread_local! {
    static WATCHING: Cell<bool> = const { Cell::new(false) };
    static PLACE: RefCell<String> = const { RefCell::new(String::new()) };
}

/// A bare file name and line. The full path names folders on the build machine.
fn place(location: &Location) -> String {
    let file = location.file();
    let name = file.rsplit(['/', '\\']).next().unwrap_or(file);
    format!("{name}:{}", location.line())
}

/// Runs `work`, turning a panic into the place where it happened. The caller
/// must discard whatever `work` was changing.
pub fn contain<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        let standard = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if !WATCHING.get() {
                return standard(info);
            }
            let place = info.location().map(place).unwrap_or_default();
            eprintln!("QueryDeck stopped a connection after an internal error at {place}");
            PLACE.set(place);
        }));
    });
    let outer = WATCHING.replace(true);
    let result = panic::catch_unwind(AssertUnwindSafe(work));
    WATCHING.set(outer);
    result.map_err(|_| PLACE.take())
}
