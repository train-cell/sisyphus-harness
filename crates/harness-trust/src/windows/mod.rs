//! What the harness needs on Windows and nowhere else (plan §2.2, Appendix B, chunk M8.5).
//!
//! **Nobody has run this on Windows.** What decides something is plain code that is compiled and tested on every system: what a path means
//! (`names`), who may talk with the kernel (`pipe`), what a command may reach (`wall`). What calls Windows (`native`) decides nothing, and
//! only the workflow `windows.yml` builds and runs it. The kernel itself does not run on Windows yet, so nothing calls these modules there.

pub mod names;
#[cfg(windows)]
pub mod native;
pub mod pipe;
pub mod wall;
