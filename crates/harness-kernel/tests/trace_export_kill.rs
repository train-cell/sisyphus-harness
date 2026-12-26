//! A kernel that is killed while it sends the spans of a run never sends them a second time by itself (decision D72).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::kills::{killed_at_a_fault_point, wait_death};
use common::provider::{Provider, answer};
use common::traces::{
    EXPORT, home_of, owner, preview, until_it_has_got, with_a_turn, with_many, yes_to,
};
use common::work::{code_of, ok};
use common::{fault_proof, spawn_with_env, start, wait_for_socket};
use serde_json::json;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

#[test]
fn after_a_kill_between_two_requests_neither_goes_again() {
    // stands in: a collector of the owner that takes the first request, and answers the second one later than the kernel lives.
    let count = AtomicUsize::new(0);
    let collector = Provider::new(move |_, mut stream| {
        if count.fetch_add(1, Ordering::SeqCst) == 0 {
            stream
                .write_all(answer("200 OK", "", "{}").as_bytes())
                .unwrap();
        } else {
            std::thread::sleep(Duration::from_secs(300));
        }
    });
    let home = home_of(&collector);
    let mut kernel = start(&home);
    with_many(&home, 501);
    let mut asking = owner(&home);
    let seen = preview(&mut asking);
    let envelope = json!({"jsonrpc": "2.0", "id": "last", "method": EXPORT, "params": yes_to(&seen, "export-1")});
    asking.send_raw(&envelope.to_string());
    until_it_has_got(&collector, 2);
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    let _kernel = start(&home);
    let refused = owner(&home).call(EXPORT, yes_to(&seen, "export-1"));
    assert_eq!(code_of(&refused), "ERR_NEEDS_REVIEW", "{refused}");
    assert_eq!(collector.got().len(), 2);
}

#[test]
fn after_a_kill_in_the_middle_somebody_has_to_look_and_nothing_goes_twice() {
    // stands in: a collector of the owner that takes the request and answers later than the kernel lives.
    let collector = Provider::new(|_, _| std::thread::sleep(Duration::from_secs(300)));
    let home = home_of(&collector);
    let mut kernel = start(&home);
    with_a_turn(&home);
    let mut asking = owner(&home);
    let seen = preview(&mut asking);
    let envelope = json!({"jsonrpc": "2.0", "id": "last", "method": EXPORT, "params": yes_to(&seen, "export-1")});
    asking.send_raw(&envelope.to_string());
    until_it_has_got(&collector, 1);
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    let _kernel = start(&home);
    let mut again = owner(&home);
    let refused = again.call(EXPORT, yes_to(&seen, "export-1"));
    assert_eq!(code_of(&refused), "ERR_NEEDS_REVIEW", "{refused}");
    assert_eq!(collector.got().len(), 1);
}

#[test]
fn a_kill_at_each_point_of_the_export_leaves_at_most_one_request() {
    for (point, requests) in [
        ("kernel.trace_export.after_intent", 0),
        ("kernel.trace_export.after_send", 1),
    ] {
        // stands in: a collector of the owner that takes everything at once.
        let collector = Provider::saying(answer("200 OK", "", "{}"));
        let home = home_of(&collector);
        let marker = home.marker("marker");
        let armed = format!("{point}:1");
        let mut kernel = spawn_with_env(
            &home,
            &[
                ("HARNESS_FAULT", &armed),
                ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
            ],
        );
        wait_for_socket(&home.socket());
        with_a_turn(&home);
        let mut asking = owner(&home);
        let seen = preview(&mut asking);
        let envelope = json!({"jsonrpc": "2.0", "id": "last", "method": EXPORT, "params": yes_to(&seen, "export-1")});
        asking.send_raw(&envelope.to_string());
        assert!(killed_at_a_fault_point(wait_death(&mut kernel)), "{point}");
        assert!(fault_proof(&marker).is_some(), "{point}");
        let _kernel = start(&home);
        let mut again = owner(&home);
        let refused = again.call(EXPORT, yes_to(&seen, "export-1"));
        assert_eq!(code_of(&refused), "ERR_NEEDS_REVIEW", "{point}: {refused}");
        assert_eq!(collector.got().len(), requests, "{point}");
        // A new command is a new yes.
        assert_eq!(
            ok(again.call(EXPORT, yes_to(&seen, "export-2")))["taken"],
            json!(1)
        );
    }
}
