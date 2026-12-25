//! A measurement of the machine that the test describes (`Home::calm`), with the limits that the test wants.

use serde_json::{Value, json};

/// All the memory of the machine of `Home::calm`.
const MEMORY_BYTES: u64 = 16_384_000 * 1024;

fn release() -> String {
    let answer = std::process::Command::new("uname")
        .arg("-r")
        .output()
        .unwrap();
    String::from_utf8(answer.stdout).unwrap().trim().to_owned()
}

/// Runs, sandboxes, test jobs and jobs of the calendar at once, in this order.
pub fn measured(limits: [u32; 4]) -> Value {
    let names = ["runs", "sandboxes", "test_jobs", "cron_jobs"];
    let mut profile = json!({
        "format": "hardware_profile/1",
        "machine": {
            "os": std::env::consts::OS,
            "os_version": release(),
            "arch": if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" },
            "cores": std::thread::available_parallelism().unwrap().get(),
            "memory_bytes": MEMORY_BYTES,
        },
        "measured_utc": "2026-12-23T10:00:00Z",
        "harness_version": "0.1.0",
        "readings": [{"reading_id": "sandboxes_at_once", "value": 2, "unit": "count", "spread": null}],
        "limits": {"local_model_bytes": null},
        "reasons": [{"limit": "local_model_bytes", "reading_id": null, "text": "δεν μετρήθηκε"}],
        "heat_before": null, "heat_after": null, "power": "none",
    });
    for (name, limit) in names.into_iter().zip(limits) {
        profile["limits"][name] = json!(limit);
        let reason = json!({"limit": name, "reading_id": "sandboxes_at_once", "text": "measured"});
        profile["reasons"].as_array_mut().unwrap().push(reason);
    }
    profile
}

/// What `ability.hardware` says about now.
pub fn numbers(basis: &str, numbers: [u32; 4]) -> Value {
    let [runs, sandboxes, test_jobs, cron_jobs] = numbers;
    json!({
        "basis": basis, "runs": runs, "sandboxes": sandboxes, "test_jobs": test_jobs, "cron_jobs": cron_jobs,
    })
}
