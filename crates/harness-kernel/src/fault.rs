//! Fault points for the kill tests (decision 0002, "Fault points"; the protocol of docs/guides/TESTKIT.md).
//!
//! `HARNESS_FAULT=<name>` or `HARNESS_FAULT=<name>:<n>` kills the process with SIGKILL at the n-th visit of
//! that point (the first by default). Before the signal the process appends one JSON line to the file named
//! by `HARNESS_FAULT_MARKER`: `{"fault": ..., "count": n, "pid": ...}`, the proof that it died there. When the
//! proof cannot be written, or the signal cannot be sent, the process goes on, because a kill without proof
//! does not count. After the signal the thread only waits: the process ends by SIGKILL and by nothing else.
//! `HARNESS_HOLD=<name>:<file>` lets every visit of that point wait until the file is there, a minute at most, for a
//! test of what happens between two steps. `<file>.here` says that somebody waits. A `;` stands between two of them.
//! Only debug builds read the variables; a release build never kills and never waits.

/// The fault points of this crate, in the order of the code.
pub const POINTS: &[&str] = &[
    "kernel.reply.before_send",
    "kernel.store_intent.after_intent",
    "kernel.store_intent.after_act",
    "kernel.guarded_intent.after_intent",
    "kernel.guarded_intent.after_act",
    "kernel.sandbox.after_intent",
    "kernel.sandbox.after_effect",
    "kernel.sandbox.after_dispatch",
    "kernel.sandbox.after_run",
    "kernel.container.after_record",
    "kernel.container.after_start",
    "kernel.job.after_intent",
    "kernel.job.after_effect",
    "kernel.job.after_dispatch",
    "kernel.job.after_row",
    "kernel.job.after_start",
    "kernel.job.after_confirm",
    "kernel.job.after_run",
    "kernel.job.after_output",
    "kernel.job.after_end",
    "kernel.stop_job.after_place",
    "kernel.effect.after_dispatch",
    "kernel.promote.before_switch",
    "kernel.promote.after_switch",
    "kernel.roll_back.after_overwrite",
    "kernel.roll_back.before_switch",
    "kernel.restore.after_plan",
    "kernel.restore.after_part",
    "kernel.settle_drift.before_compare",
    "kernel.settle_drift.before_act",
    "kernel.put_away.after_question",
    "kernel.trace_export.after_intent",
    "kernel.trace_export.after_send",
];

/// Every fault point of this crate, in the order of the code.
#[must_use]
pub const fn points() -> &'static [&'static str] {
    POINTS
}

#[cfg(debug_assertions)]
mod armed {
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// The point named by the environment, with the visit that kills.
    struct Armed {
        name: String,
        nth: u64,
        seen: AtomicU64,
    }

    /// Reads `HARNESS_FAULT` once. A bad number kills nothing.
    fn armed() -> Option<&'static Armed> {
        static ARMED: OnceLock<Option<Armed>> = OnceLock::new();
        ARMED
            .get_or_init(|| {
                let text = std::env::var("HARNESS_FAULT").ok()?;
                let (name, nth) = match text.split_once(':') {
                    Some((name, number)) => (name.to_owned(), number.parse::<u64>().ok()?),
                    None => (text, 1),
                };
                Some(Armed {
                    name,
                    nth,
                    seen: AtomicU64::new(0),
                })
            })
            .as_ref()
    }

    /// Counts one visit of `name`. Returns the visit number when this visit is the one that kills.
    pub fn visit(name: &str) -> Option<u64> {
        let armed = armed()?;
        if name != armed.name {
            return None;
        }
        let seen = armed.seen.fetch_add(1, Ordering::SeqCst) + 1;
        (seen == armed.nth).then_some(seen)
    }
}

/// Writes the proof and kills the process. Returns only when the process could not be killed.
#[cfg(debug_assertions)]
fn die(name: &str, visit: u64) {
    use std::io::Write;
    if let Ok(marker) = std::env::var("HARNESS_FAULT_MARKER")
        && !marker.is_empty()
    {
        let line = format!(
            "{{\"fault\":\"{name}\",\"count\":{visit},\"pid\":{}}}\n",
            std::process::id()
        );
        let written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&marker)
            .and_then(|mut file| file.write_all(line.as_bytes()));
        if let Err(error) = written {
            eprintln!(
                "fault point {name}: the proof was not written, so the process goes on: {error}"
            );
            return;
        }
    }
    if let Err(error) =
        nix::sys::signal::kill(nix::unistd::Pid::this(), nix::sys::signal::Signal::SIGKILL)
    {
        eprintln!(
            "fault point {name}: the kill could not be sent, so the process goes on: {error}"
        );
        return;
    }
    loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// Waits at a point that `HARNESS_HOLD` names.
#[cfg(debug_assertions)]
fn hold(name: &str) {
    let Ok(text) = std::env::var("HARNESS_HOLD") else {
        return;
    };
    let mut holds = text.split(';').filter_map(|one| one.split_once(':'));
    let Some((_, file)) = holds.find(|(point, _)| *point == name) else {
        return;
    };
    if let Err(error) = std::fs::write(format!("{file}.here"), "") {
        eprintln!("fault point {name}: nobody can be told that it waits, so it goes on: {error}");
        return;
    }
    let begin = std::time::Instant::now();
    while !std::path::Path::new(file).exists() && begin.elapsed().as_secs() < 60 {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// Kills the process when `name` is the armed point and this is its visit, or waits there. A release build does nothing.
pub fn point(name: &str) {
    debug_assert!(POINTS.contains(&name), "unknown fault point {name}");
    #[cfg(debug_assertions)]
    {
        if let Some(visit) = armed::visit(name) {
            die(name, visit);
        }
        hold(name);
    }
    #[cfg(not(debug_assertions))]
    let _ = name;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_names_every_point_once() {
        let mut names: Vec<&str> = points().to_vec();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), points().len());
        assert!(points().iter().all(|name| name.starts_with("kernel.")));
    }
}
