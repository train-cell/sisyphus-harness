//! A provider whose key a program of the owner prints (plan §5.4, H12). The program is a script of the test, the provider is a server of the
//! test, and the key is made up.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::start_with_vault;
use common::provider::{Provider, answer, home_with, keep_key, key, question, reserve};
use common::work::{code_of, contract, ok, system, token_of, worker};
use common::{Client, Home, start};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A program that notes each start beside itself and then does what these lines say.
fn program(home: &Home, lines: &str) -> PathBuf {
    program_in(&home.path(), home, lines)
}

fn program_in(folder: &Path, home: &Home, lines: &str) -> PathBuf {
    let path = folder.join("manager");
    let text = format!(
        "#!/bin/sh\necho x >> '{}'\n{lines}\n",
        starts(home).display()
    );
    fs::write(&path, text).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path.canonicalize().unwrap()
}

fn starts(home: &Home) -> PathBuf {
    home.path().join("starts")
}

fn count(home: &Home) -> usize {
    fs::read_to_string(starts(home)).map_or(0, |text| text.lines().count())
}

/// The key in two pieces, so that it stands whole in no file of the test.
fn prints_the_key() -> String {
    let key = key();
    let (first, second) = key.split_at(9);
    format!("printf '%s%s\\n' '{first}' '{second}'")
}

fn wish(program: &Path) -> Value {
    json!({"command_id": "cmd-1", "name": "cloud-key", "command": [program.to_str().unwrap(), "read"]})
}

fn submit(home: &Home, run_id: &str, session: &str, surface: &str) -> String {
    submit_with(home, run_id, (session, surface), |_| {})
}

fn submit_with(
    home: &Home,
    run_id: &str,
    (session, surface): (&str, &str),
    change: impl FnOnce(&mut Value),
) -> String {
    let mut system = system(home);
    let mut contract = contract(run_id);
    change(&mut contract);
    contract["session_id"] = json!(session);
    contract["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    system.call(
        "ledger.session_create",
        json!({"session_id": session, "surface": surface, "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    token_of(&system.call(
        "run.submit",
        json!({"command_id": format!("submit-{run_id}"), "contract": contract}),
    ))
}

/// Asks the provider once, and waits for the whole answer.
fn ask(home: &Home, worker: &mut Client, run_id: &str) -> Value {
    let entry_id = reserve(home, run_id, json!({}));
    let begun = worker.call(
        "provider.open_request",
        json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("Γεια")}),
    );
    let id = ok(begun)["request_id"].clone();
    loop {
        let piece = ok(worker.call(
            "provider.read_answer",
            json!({"run_id": run_id, "request_id": id, "wait_ms": 5_000}),
        ));
        if piece["has_ended"] == json!(true) {
            return piece;
        }
    }
}

fn stands_in_a_file(folder: &Path, text: &str) -> bool {
    fs::read_dir(folder).unwrap().flatten().any(|entry| {
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            return stands_in_a_file(&entry.path(), text);
        }
        kind.is_file()
            && fs::read(entry.path())
                .unwrap()
                .windows(text.len())
                .any(|part| part == text.as_bytes())
    })
}

fn state(home: &Home) -> Value {
    ok(system(home).call("trust.secret_status", json!({"name": "cloud-key"})))
}

#[test]
fn a_question_goes_out_with_the_key_that_the_program_prints_and_no_file_has_it() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let mut kernel = start(&home);
    let program = program(&home, &prints_the_key());
    let set = ok(home.owner().call("trust.secret_command", wish(&program)));
    let expected = json!({"name": "cloud-key", "is_set": true, "from_command": true});
    assert_eq!(set, expected);
    assert_eq!(state(&home), expected);
    // It was tried while the owner was there, and that counts for the first request.
    assert_eq!(count(&home), 1);

    let token = submit(&home, "run-1", "sess-1", "tui");
    let mut worker = worker(&home, &token);
    for _ in 0..2 {
        assert_eq!(ask(&home, &mut worker, "run-1")["status"], json!(200));
    }
    let asked = provider.got();
    let sent: Vec<_> = asked
        .iter()
        .map(|got| got.header("authorization").unwrap().to_owned())
        .collect();
    assert_eq!(sent, vec![format!("Bearer {}", key()); 2]);
    assert_eq!(count(&home), 1);

    // Whoever writes a text for a channel hides it as every stored key.
    let text = json!({"text": format!("<{}>", key())});
    let shown = ok(system(&home).call("trust.redact", text));
    assert_eq!(shown, json!({"text": "<***>"}));
    kernel.stop();
    assert!(!stands_in_a_file(&home.path(), &key()));
}

#[test]
fn a_run_where_nobody_sits_starts_no_program_and_may_use_what_it_has_printed() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let program = program(&home, &prints_the_key());
    let mut first = start_with_vault(&home, &[]);
    ok(home.owner().call("trust.secret_command", wish(&program)));
    first.stop();
    assert_eq!(count(&home), 1);

    // Another kernel knows the words of the program and has seen no key.
    let mut kernel = start_with_vault(&home, &[]);
    assert_eq!(state(&home)["from_command"], json!(true));
    for (run_id, surface) in [("run-1", "cron"), ("run-2", "eval")] {
        let token = submit(&home, run_id, &format!("sess-{run_id}"), surface);
        let refused = ask(&home, &mut worker(&home, &token), run_id);
        assert_eq!(
            refused["failed"]["code"],
            json!("ERR_SECRET_COMMAND"),
            "{surface}: {refused}"
        );
    }
    assert_eq!(count(&home), 1);
    assert!(provider.got().is_empty());

    let token = submit(&home, "run-3", "sess-3", "tui");
    assert_eq!(
        ask(&home, &mut worker(&home, &token), "run-3")["status"],
        json!(200)
    );
    let token = submit(&home, "run-4", "sess-4", "eval");
    assert_eq!(
        ask(&home, &mut worker(&home, &token), "run-4")["status"],
        json!(200)
    );
    assert_eq!(count(&home), 2);
    kernel.stop();
    // Neither the vault nor a list of names has it to read.
    assert!(!stands_in_a_file(&home.path(), &key()));

    let mut last = start_with_vault(&home, &[]);
    let drop = json!({"command_id": "cmd-2", "name": "cloud-key"});
    assert_eq!(
        ok(home.owner().call("trust.secret_delete", drop))["deleted"],
        json!(true)
    );
    assert_eq!(state(&home), json!({"name": "cloud-key", "is_set": false}));
    last.stop();
}

#[test]
fn only_the_owner_names_a_program_and_one_that_prints_no_key_is_not_kept() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    let program = program(&home, "echo Zx81; exit 1");
    let refused = system(&home).call("trust.secret_command", wish(&program));
    assert_eq!(refused["error"]["code"], json!(-32001), "{refused}");
    assert_eq!(count(&home), 0);

    let failed = home.owner().call("trust.secret_command", wish(&program));
    assert_eq!(code_of(&failed), "ERR_SECRET_COMMAND");
    assert!(!failed.to_string().contains("Zx81"), "{failed}");
    assert_eq!(state(&home), json!({"name": "cloud-key", "is_set": false}));

    let line = json!({"command_id": "cmd-3", "name": "cloud-key", "command": ["op read x"]});
    let typed = home.owner().call("trust.secret_command", line);
    assert_eq!(code_of(&typed), "ERR_SECRET_COMMAND");
}

/// A model that works in a project writes there, and the kernel starts this program outside of every sandbox.
#[test]
fn a_program_in_the_folder_of_a_project_is_not_started() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    let project = tempfile::tempdir().unwrap();
    let program = program_in(project.path(), &home, &prints_the_key());
    // Nobody has worked in its folder yet.
    ok(home.owner().call("trust.secret_command", wish(&program)));
    assert_eq!(count(&home), 1);
    let token = submit_with(&home, "run-1", ("sess-1", "tui"), |contract| {
        contract["project"]["root"] = json!(project.path().canonicalize().unwrap());
    });
    let mut one = worker(&home, &token);
    let elsewhere = submit(&home, "run-2", "sess-1", "tui");
    let mut two = worker(&home, &elsewhere);
    for (worker, run_id) in [(&mut one, "run-1"), (&mut two, "run-2")] {
        let entry_id = reserve(&home, run_id, json!({}));
        let refused = worker.call(
            "provider.open_request",
            json!({"run_id": run_id, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("Γεια")}),
        );
        assert_eq!(code_of(&refused), "ERR_SECRET_COMMAND", "{refused}");
    }

    // The words behind a program of the system can lead there too, and so can a link. One that stands there can be turned.
    let (link, turned) = (home.path().join("link"), project.path().join("turned"));
    std::os::unix::fs::symlink(&program, &link).unwrap();
    let outside = self::program(&home, &prints_the_key());
    std::os::unix::fs::symlink(&outside, &turned).unwrap();
    let text = |path: &Path| path.to_str().unwrap().to_owned();
    let inside = |rest: &str| text(&project.path().canonicalize().unwrap().join(rest));
    std::os::unix::fs::symlink("/usr", project.path().join("usr")).unwrap();
    let env = |word: String| vec!["/usr/bin/env".to_owned(), word, text(&outside)];
    for (number, words) in [
        vec![text(&program)],
        vec![text(&link)],
        vec![text(&turned)],
        vec!["/bin/sh".to_owned(), text(&program)],
        // A list of folders is one word, and what stands in one of them can be the program that a word names.
        env(format!("PATH={}:/usr/bin:/bin", inside("bin"))),
        env(format!("PATH=/usr/bin:/bin:{}", inside("bin"))),
        env(format!("PATH={}:/usr/bin:/bin", inside("not/made/yet"))),
        env(format!("PATH={}:/usr/bin:/bin", inside("usr/bin"))),
    ]
    .into_iter()
    .enumerate()
    {
        let line =
            json!({"command_id": format!("again-{number}"), "name": "other-key", "command": words});
        let refused = home.owner().call("trust.secret_command", line);
        assert_eq!(code_of(&refused), "ERR_SECRET_COMMAND", "{refused}");
    }
    assert_eq!(count(&home), 1);
    assert!(provider.got().is_empty());
}

/// A run can have been made in the home of a person, and no tool works there. If that closed everything below it, no program of the person
/// would be left.
#[test]
fn a_run_in_the_home_of_the_person_closes_no_program_of_theirs() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let person = tempfile::tempdir().unwrap();
    let person = person.path().canonicalize().unwrap();
    let _kernel = start_with_vault(&home, &[("HOME", person.to_str().unwrap())]);
    let token = submit_with(&home, "run-1", ("sess-1", "tui"), |contract| {
        contract["project"]["root"] = json!(person);
    });
    let program = program_in(&person, &home, &prints_the_key());
    ok(home.owner().call("trust.secret_command", wish(&program)));
    ask(&home, &mut worker(&home, &token), "run-1");
    assert_eq!(provider.got().len(), 1);
}

#[test]
fn a_key_that_is_typed_takes_the_place_of_the_program_and_the_other_way_round() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    let program = program(&home, &prints_the_key());
    ok(home.owner().call("trust.secret_command", wish(&program)));
    keep_key(&home);
    assert_eq!(state(&home), json!({"name": "cloud-key", "is_set": true}));
    ok(home.owner().call(
        "trust.secret_command",
        json!({
            "command_id": "cmd-9", "name": "cloud-key", "command": [program.to_str().unwrap()]
        }),
    ));
    assert_eq!(state(&home)["from_command"], json!(true));
    // A repeat of a command gives its answer and changes nothing. The program is tried before, because it may wait for a person.
    let again = ok(home.owner().call("trust.secret_command", wish(&program)));
    assert_eq!(again["is_set"], json!(true));
}

#[test]
fn a_program_that_waits_for_a_person_keeps_nobody_else_waiting() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let gate = home.path().join("gate");
    let program = program(&home, &prints_the_key());
    let mut first = start_with_vault(&home, &[]);
    ok(home.owner().call("trust.secret_command", wish(&program)));
    first.stop();
    // From now on it waits for a finger, which is a file here.
    let lines = format!(
        "while ! test -e '{}'; do sleep 0.1; done\n{}",
        gate.display(),
        prints_the_key()
    );
    self::program(&home, &lines);

    let _kernel = start_with_vault(&home, &[]);
    let token = submit(&home, "run-1", "sess-1", "tui");
    let mut worker = worker(&home, &token);
    let entry_id = reserve(&home, "run-1", json!({}));
    let began = Instant::now();
    let begun = ok(worker.call(
        "provider.open_request",
        json!({"run_id": "run-1", "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("Γεια")}),
    ));
    let until = Instant::now() + Duration::from_secs(20);
    while count(&home) == 1 {
        assert!(Instant::now() < until, "the program was never asked");
        std::thread::sleep(Duration::from_millis(20));
    }
    // It waits now. The others get their answers: another store of a key, and the words that a channel shows.
    let value = json!({"name": "other-key", "value": format!("{}-other", key())});
    ok(home.owner().call("trust.secret_set", value));
    ok(system(&home).call("trust.redact", json!({"text": "Γεια"})));
    assert!(began.elapsed() < Duration::from_secs(20));
    assert!(provider.got().is_empty());

    fs::write(&gate, "").unwrap();
    let id = begun["request_id"].clone();
    let piece = loop {
        let piece = ok(worker.call(
            "provider.read_answer",
            json!({"run_id": "run-1", "request_id": id, "wait_ms": 5_000}),
        ));
        if piece["has_ended"] == json!(true) {
            break piece;
        }
    };
    assert_eq!(piece["status"], json!(200), "{piece}");
}

/// The owner names a program that waits for a finger. Whoever answers a question or stores another key meanwhile does not wait with them.
#[test]
fn a_program_that_is_tried_holds_up_no_other_act() {
    let provider = Provider::saying(answer("200 OK", "", "{}"));
    let home = home_with(&provider.address());
    let _kernel = start(&home);
    let gate = home.path().join("gate");
    let lines = format!(
        "while ! test -e '{}'; do sleep 0.1; done\n{}",
        gate.display(),
        prints_the_key()
    );
    let program = program(&home, &lines);
    std::thread::scope(|scope| {
        let named = scope.spawn(|| home.owner().call("trust.secret_command", wish(&program)));
        let until = Instant::now() + Duration::from_secs(20);
        while count(&home) == 0 {
            assert!(Instant::now() < until, "the program was never tried");
            std::thread::sleep(Duration::from_millis(20));
        }
        // It opens in the end, whatever happens to the other act.
        let opens = scope.spawn(|| {
            std::thread::sleep(Duration::from_secs(8));
            fs::write(&gate, "").unwrap();
        });
        let value = json!({"name": "other-key", "value": format!("{}-other", key())});
        ok(home.owner().call("trust.secret_set", value));
        assert!(!gate.exists(), "it waited for the program");
        opens.join().unwrap();
        assert_eq!(ok(named.join().unwrap())["from_command"], json!(true));
    });
}
