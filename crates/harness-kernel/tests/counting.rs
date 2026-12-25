//! Tokens are counted in a process of its own: a hostile tokenizer file costs a count, and never the kernel (plan 5.4, H6).
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::work::system;
use harness_kernel::counting::CountProcess;
use harness_tokenizer::count::{Book, CountError, CountRequest, Here, Reader};
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::fs;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::process::Command;
use std::sync::mpsc;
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

/// It stays as long as the kernel. With a pipe of a sandboxed command that starts at the same moment it would keep the kernel waiting
/// for the end of that command's output, and with the pipe of a warden it would hide the end of the kernel.
#[test]
fn the_process_has_no_open_file_of_the_kernel() {
    let folder = TempDir::new().expect("a folder");
    let mark = folder.path().join("ready");
    // Of twenty one has a number above twenty, which no shell uses for itself. It is not always the last one: another test can
    // close a file meanwhile, and its number is given again.
    let files: Vec<fs::File> = (0..20)
        .map(|_| fs::File::open("/dev/null").expect("a file"))
        .collect();
    let highest = files.iter().max_by_key(|file| file.as_raw_fd());
    let file = highest.expect("a file");
    let number = file.as_raw_fd();
    assert!(number > 20, "{number}");
    // It stays open for a program that starts.
    fcntl(file, FcntlArg::F_SETFD(FdFlag::empty())).expect("it stays open");
    let program = folder.path().join("counter");
    let text = format!(
        "#!/bin/sh\nif [ -e /dev/fd/{number} ]; then echo open; else echo closed; fi > '{}'\n",
        mark.display()
    );
    fs::write(&program, text).expect("a program");
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).expect("its rights");
    // A program that starts in the usual way has the file. The system also looks at a new program when it starts for the first time,
    // and on a busy computer that takes longer than a count may.
    let usual = Command::new(&program).status().expect("it starts");
    assert!(usual.success());
    assert_eq!(fs::read_to_string(&mark).expect("it ran"), "open\n");
    fs::remove_file(&mark).expect("the first answer is away");
    // It answers nothing, so there is no count.
    let counter = CountProcess::new(program);
    assert!(counter.count(Path::new("/x"), "0", &["a"]).is_err());
    assert_eq!(fs::read_to_string(&mark).expect("it ran"), "closed\n");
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
        // On a very busy computer nobody can say at once whose fault it is, and then the file is tried again. How often that
        // happens is up to the computer: eight times in a row were seen.
        let got = (0..60)
            .map(|_| reason(count(&book, &id(name), &text)))
            .find(|got| !got.contains("in time"))
            .unwrap_or_else(|| panic!("{name}: no reason that lies in the file"));
        assert!(got.contains(why), "{name}: {got}");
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

/// A client waits ten seconds for an answer, and a busy computer needs a moment more to say it.
const IN_TIME: Duration = Duration::from_secs(12);

#[test]
fn nobody_waits_for_one_hostile_file_more_than_once() {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "good", &Value::Null, r"\s+");
    write_model(models.path(), "slow", &Value::Null, "(?!x)a*b");
    let book = Book::new(Box::new(process()));
    let id = ids(&book, models.path());
    let (slow, good) = (id("slow"), id("good"));
    let text = "a".repeat(1_000_000);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                let began = Instant::now();
                reason(count(&book, &slow, &text));
                assert!(began.elapsed() < IN_TIME, "{:?}", began.elapsed());
            });
        }
        std::thread::sleep(Duration::from_millis(300));
        let began = Instant::now();
        // On a very busy computer the one before may need longer than anybody waits. Then that is the answer.
        match count(&book, &good, "ένα δύο") {
            Ok(tokens) => assert_eq!(tokens, 2),
            other => assert!(reason(other).contains("others")),
        }
        assert!(began.elapsed() < IN_TIME, "{:?}", began.elapsed());
    });
    assert_eq!(count(&book, &good, "ένα δύο"), Ok(2));
}

#[test]
fn a_process_that_stands_still_is_ended_and_the_next_one_counts() {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "good", &Value::Null, r"\s+");
    let apart = process();
    let model = apart.search(models.path()).expect("a search").models[0].clone();
    let ask = move |apart: &CountProcess| {
        apart
            .count(&model.path, &model.tokenizer_sha256, &["ένα δύο"])
            .map(|counts| counts[0].tokens)
    };
    assert_eq!(ask(&apart), Ok(2));
    // It is ours, and it needs no processor time from now on.
    let still = Pid::from_raw(apart.process_id().expect("a process") as i32);
    kill(still, Signal::SIGSTOP).expect("a signal");
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let first = ask(&apart);
        // intentionally ignored: the test has failed already when nobody listens
        let _ = tell.send((first, ask(&apart)));
    });
    let answers = told.recv_timeout(IN_TIME);
    if answers.is_err() {
        kill(still, Signal::SIGKILL).expect("a signal");
    }
    let (first, second) = answers.expect("an answer in time");
    assert!(first.is_err(), "{first:?}");
    assert_eq!(second, Ok(2), "the file is not to blame");
    assert!(kill(still, None).is_err(), "{still} is still there");
}

/// The processor time of a process, in seconds.
fn worked(process: Pid) -> f64 {
    let listed = Command::new("/bin/ps")
        .args(["-o", "time=", "-p", &process.to_string()])
        .output();
    String::from_utf8(listed.expect("a list").stdout)
        .expect("text")
        .trim()
        .split(':')
        .fold(0.0, |sum, part| {
            sum * 60.0 + part.parse::<f64>().unwrap_or(0.0)
        })
}

#[test]
fn a_file_that_has_worked_long_is_to_blame_also_when_the_computer_is_busy() {
    // A computer that is too busy for this test has ended the process already, or lets it go on too late. Then nothing was seen.
    let why = (0..5).find_map(|_| held_up_after_long_work());
    if let Some(why) = why {
        assert!(why.contains("takes too long"), "{why}");
    }
}

/// What is said of a file that works a while and then does not get the processor. Nothing when the test itself came too late.
fn held_up_after_long_work() -> Option<String> {
    let models = TempDir::new().expect("a folder");
    write_model(models.path(), "slow", &Value::Null, "(?!x)a*b");
    let apart = process();
    let model = apart.search(models.path()).expect("a search").models[0].clone();
    let ask = |text: &str| apart.count(&model.path, &model.tokenizer_sha256, &[text]);
    ask("ab").ok()?;
    let process = Pid::from_raw(apart.process_id()? as i32);
    let text = "a".repeat(1_000_000);
    std::thread::scope(|scope| {
        let began = Instant::now();
        let asked = scope.spawn(|| ask(&text));
        // It works a while, and then others get the processor. That is what a busy computer does to it.
        while worked(process) < 2.5 && began.elapsed() < Duration::from_secs(8) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let long = worked(process) >= 2.5;
        let stood = kill(process, Signal::SIGSTOP).is_ok();
        std::thread::sleep(Duration::from_millis(8_200).saturating_sub(began.elapsed()));
        let goes_on = kill(process, Signal::SIGCONT).is_ok();
        let in_time = stood && goes_on && began.elapsed().as_millis() < 8_600;
        let why = asked.join().expect("no panic").expect_err("no count");
        (long && in_time).then(|| why.to_string())
    })
}

/// A program that takes the place of the process and does what these lines of a shell say.
fn acts(folder: &TempDir, lines: &str) -> CountProcess {
    let program = folder.path().join("program");
    fs::write(folder.path().join("lines"), lines).expect("the lines");
    if !program.exists() {
        symlink(ACTS, &program).expect("a link");
    }
    CountProcess::new(program)
}

const ACTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/common/acts.sh");
const SEVEN: &str = r#"echo '{"counted":[{"tokens":7,"reformed":false}]}'"#;

fn seven(apart: &CountProcess) -> Result<u64, String> {
    apart
        .count(Path::new("/a"), "digest", &["text"])
        .map(|counts| counts[0].tokens)
        .map_err(|error| error.to_string())
}

#[test]
fn a_process_that_leaves_its_output_to_another_one_holds_nobody() {
    let folder = TempDir::new().expect("a folder");
    // The other one ends by itself, some time after everybody has gone.
    let apart = acts(&folder, "read -r question; sleep 20 & wait");
    let began = Instant::now();
    assert!(seven(&apart).is_err());
    assert!(began.elapsed() < IN_TIME, "{:?}", began.elapsed());
}

#[test]
fn a_file_is_not_blamed_for_the_memory_of_those_before_it() {
    let folder = TempDir::new().expect("a folder");
    let apart = acts(
        &folder,
        &format!("read -r one; {SEVEN}; read -r two; exit 72"),
    );
    for _ in 0..3 {
        assert_eq!(seven(&apart), Ok(7));
    }
    let alone = acts(&folder, "read -r one; exit 72");
    let why = seven(&alone).expect_err("no count");
    assert!(why.contains("too much memory"), "{why}");
}

#[test]
fn a_long_search_holds_no_count() {
    let folder = TempDir::new().expect("a folder");
    let search = r#"sleep 3; echo '{"found":{"models":[],"skipped":[]}}'"#;
    let apart = acts(
        &folder,
        &format!("while read -r q; do case $q in *search*) {search};; *) {SEVEN};; esac; done"),
    );
    std::thread::scope(|scope| {
        let search = scope.spawn(|| apart.search(folder.path()).map(|_| Instant::now()));
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(seven(&apart), Ok(7));
        let counted = Instant::now();
        let searched = search.join().expect("no panic").expect("a search");
        assert!(counted < searched);
    });
}

#[test]
fn a_file_is_not_blamed_when_the_process_cannot_start() {
    let folder = TempDir::new().expect("a folder");
    let apart = CountProcess::new(folder.path().join("program"));
    let why = seven(&apart).expect_err("no program");
    assert!(why.contains("cannot be started"), "{why}");
    acts(&folder, &format!("read -r q; {SEVEN}"));
    assert_eq!(seven(&apart), Ok(7));
}

#[test]
fn those_who_wait_behind_a_file_that_is_refused_do_not_try_it_again() {
    let folder = TempDir::new().expect("a folder");
    let starts = folder.path().join("starts");
    let apart = acts(
        &folder,
        &format!(
            "echo x >> '{}'; read -r q; sleep 1; exit 71",
            starts.display()
        ),
    );
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| assert!(seven(&apart).expect_err("no count").contains("too long")));
        }
    });
    assert_eq!(fs::read_to_string(&starts).expect("the starts"), "x\n");
}

#[test]
fn the_process_gets_nothing_of_the_environment_and_of_the_place_of_the_kernel() {
    assert!(std::env::var_os("HOME").is_some(), "the test has one");
    let folder = TempDir::new().expect("a folder");
    let apart = acts(
        &folder,
        &format!(r#"read -r q; if [ -z "$HOME" ] && [ "$PWD" = / ]; then {SEVEN}; fi"#),
    );
    assert_eq!(seven(&apart), Ok(7));
}
