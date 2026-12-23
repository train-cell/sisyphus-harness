//! Tokens are counted in a process of its own: a hostile tokenizer file costs a count, and never the kernel (plan 5.4, H6).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::work::system;
use harness_kernel::counting::CountProcess;
use harness_tokenizer::count::{Book, CountError, CountRequest, Here, Reader};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};
use tempfile::TempDir;

/// A tokenizer with one token for each piece that `split` leaves. What it does to the text before that is `normalizer`.
fn write_model(root: &Path, name: &str, normalizer: &Value, split: &str) {
    let folder = root.join(name);
    fs::create_dir_all(&folder).expect("a folder");
    let file = json!({
        "version": "1.0", "truncation": null, "padding": null, "added_tokens": [], "normalizer": normalizer,
        "pre_tokenizer": {"type": "Split", "pattern": {"Regex": split}, "behavior": "Removed", "invert": false},
        "post_processor": null, "decoder": null,
        "model": {"type": "WordLevel", "vocab": {"?": 0, "μνήμη": 1}, "unk_token": "?"}
    });
    fs::write(folder.join("tokenizer.json"), file.to_string()).expect("a tokenizer");
}

fn process() -> CountProcess {
    CountProcess::new(common::kernel_binary().into())
}

/// The profile of each model by its name.
fn ids(book: &Book, root: &Path) -> impl Fn(&str) -> String {
    let found = book.discover(root, None, &[]).expect("a search");
    move |name| {
        let mut all = found.profiles.iter();
        let report = all.find(|report| report.profile.model_id.0 == name);
        report.expect("a profile").profile.profile_id.0.clone()
    }
}

fn count(book: &Book, id: &str, text: &str) -> Result<i64, CountError> {
    let request = CountRequest {
        profile_id: Some(id.to_owned()),
        text: text.to_owned(),
        serialized: true,
        text_class: None,
    };
    book.count(&request).map(|count| count.tokens)
}

fn reason(result: Result<i64, CountError>) -> String {
    match result {
        Err(CountError::Unavailable(reason)) => reason,
        other => panic!("this must not count: {other:?}"),
    }
}

#[test]
fn it_finds_and_counts_what_the_same_code_does_here_and_goes_on_after_somebody_ended_it() {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "λέξεις", &Value::Null, r"\s+");
    fs::create_dir_all(models.path().join("weights")).expect("a folder");
    fs::write(models.path().join("weights/a.gguf"), "x").expect("weights");
    let (apart, here) = (process(), Here::default());
    let found = apart.search(models.path()).expect("a search");
    assert_eq!(found, here.search(models.path()).expect("a search"));
    assert_eq!((found.models.len(), found.skipped.len()), (1, 1));
    let model = &found.models[0];
    let texts = ["Η μνήμη\nτου test", "", "🙂 «α»"];
    let ask = |reader: &dyn Reader| reader.count(&model.path, &model.tokenizer_sha256, &texts);
    let counts = ask(&apart).expect("counts");
    assert_eq!(counts, ask(&here).expect("counts"));
    assert_eq!(counts[0].tokens, 4);

    let first = apart.process_id().expect("a process");
    kill(Pid::from_raw(first as i32), Signal::SIGKILL).expect("a signal");
    assert_eq!(ask(&apart).expect("counts of the next process"), counts);
    assert_ne!(apart.process_id(), Some(first));
    assert!(apart.search(Path::new("/no/such/folder")).is_err());
    assert_eq!(ask(&apart).expect("counts after an error"), counts);
}

#[test]
fn a_file_that_takes_for_ever_or_fills_the_memory_costs_one_count_and_the_others_go_on() {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "good", &Value::Null, r"\s+");
    write_model(models.path(), "slow", &Value::Null, "(?!x)a*b");
    let grows =
        json!({"type": "Replace", "pattern": {"String": "a"}, "content": "b".repeat(100_000)});
    write_model(models.path(), "large", &grows, r"\s+");
    let book = Book::new(Box::new(process()));
    let id = ids(&book, models.path());
    let text = "a".repeat(1_000_000);

    for (name, why) in [("large", "too much memory"), ("slow", "takes too long")] {
        assert!(reason(count(&book, &id(name), &text)).contains(why));
        // The others do not notice, and nobody waits for this file a second time.
        assert_eq!(count(&book, &id("good"), "ένα δύο"), Ok(2));
        let began = Instant::now();
        assert!(reason(count(&book, &id(name), "a")).contains(why));
        assert!(began.elapsed() < Duration::from_secs(1), "{name}");
    }
    // Whoever looks again may have another file there.
    let id = ids(&book, models.path());
    assert_eq!(count(&book, &id("slow"), "aab"), Ok(0));
}

/// The processes that this one has started.
fn children(parent: u32) -> Vec<String> {
    let listed = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid="])
        .output();
    String::from_utf8(listed.expect("a list").stdout)
        .expect("text")
        .lines()
        .filter_map(|line| line.split_whitespace().collect::<Vec<_>>().try_into().ok())
        .filter(|[_, of]: &[&str; 2]| *of == parent.to_string())
        .map(|[pid, _]| pid.to_owned())
        .collect()
}

#[test]
fn the_real_kernel_counts_with_it_and_a_killed_kernel_leaves_none_behind() {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "λέξεις", &Value::Null, r"\s+");
    write_model(models.path(), "slow", &Value::Null, "(?!x)a*b");
    let home = Home::new();
    let mut kernel = common::start(&home);
    let mut system = system(&home);
    let found = system.call("tokenizer.discover_local", json!({"root": models.path()}));
    let id = |at: usize| found["result"]["profiles"][at]["profile"]["profile_id"].clone();
    let counted = system.call(
        "tokenizer.count",
        json!({"profile_id": id(1), "text": "Η μνήμη του test", "serialized": true}),
    );
    assert_eq!(counted["result"]["tokens"], json!(4), "{found} {counted}");
    let [worker] = <[String; 1]>::try_from(children(kernel.child.id())).expect("one process");

    // It works on something that takes long while the kernel dies.
    system.send_raw(
        &json!({"jsonrpc": "2.0", "id": "slow", "method": "tokenizer.count",
        "params": {"profile_id": id(0), "text": "a".repeat(1_000_000)}})
        .to_string(),
    );
    std::thread::sleep(Duration::from_millis(300));
    kernel.child.kill().expect("a signal");
    kernel.child.wait().expect("the end");
    // Long before its own limit of time.
    let deadline = Instant::now() + Duration::from_secs(2);
    let worker = Pid::from_raw(worker.parse().expect("a number"));
    while kill(worker, None).is_ok() {
        assert!(
            Instant::now() < deadline,
            "the process {worker} is still there"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}
