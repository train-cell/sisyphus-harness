//! The folder that a run works in: never the app home or a place around it, and always the one that it was made for.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    contract, ok, project, refused, run_in, session, shell, start_calm, start_on_machine, submit,
};
use common::sandbox::{RUN, approved, text_of, wait_for, wish};
use common::{Client, Home, spawn_at, wait_for_socket};
use serde_json::{Value, json};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

fn folder(home: &Home, name: &str) -> PathBuf {
    let folder = home.marker(name);
    std::fs::create_dir_all(&folder).unwrap();
    folder.canonicalize().unwrap()
}

/// Asks for a run in this folder, in a session of its own.
fn wanted(client: &mut Client, run: &str, root: &Path) -> Value {
    let session_id = format!("sess-{run}");
    session(client, &session_id, "tui");
    let contract = contract(run, &session_id, root.to_str().unwrap(), json!({}));
    json!({"command_id": format!("cmd-{run}"), "contract": contract})
}

/// What the rules say about a file tool that writes this file.
fn writes(client: &mut Client, run: &str, file: &Path) -> String {
    let request = json!({"permission": "fs_write", "tool_class": "edit", "paths": [file]});
    let answer = client.call(
        "trust.check_permission",
        json!({"run_id": run, "request": request}),
    );
    match answer.get("result") {
        Some(judged) => judged["verdict"].as_str().unwrap().to_owned(),
        None => answer["error"]["data"]["code"].as_str().unwrap().to_owned(),
    }
}

/// The settings of the owner, the kill switch and the token of the owner lie in the app home. Its name has an accent here, so it has
/// a second spelling, and the disk takes capitals for small letters.
#[test]
fn no_run_works_in_the_app_home_or_around_it() {
    let home = Home::new();
    let app_home = home.marker("σπίτι");
    std::fs::create_dir(&app_home).unwrap();
    let real = app_home.canonicalize().unwrap();
    let link = home.marker("δεσμός");
    symlink(&app_home, &link).unwrap();
    // The kernel itself knows its home by a link.
    let _kernel = spawn_at(&link, &[]);
    wait_for_socket(&real.join("run/kernel.sock"));
    let token = std::fs::read_to_string(real.join("run/system.token")).unwrap();
    let mut system = Client::connect(&real.join("run/kernel.sock"));
    system.handshake(Some(token.trim()));

    let around = real.parent().unwrap().to_path_buf();
    let to_config = home.marker("ρυθμίσεις");
    symlink(real.join("config"), &to_config).unwrap();
    let roots = [
        real.clone(),
        around.clone(),
        around.parent().unwrap().to_path_buf(),
        PathBuf::from("/"),
        real.join("config"),
        real.join("run"),
        real.join("δεν υπάρχει/ακόμη"),
        link.clone(),
        link.join("config"),
        to_config,
        around.join("σπι\u{301}τι/config"),
        around.join("ΣΠΊΤΙ"),
        PathBuf::from(format!("/System/Volumes/Data{}", real.display())),
        PathBuf::from(format!("/System/Volumes/Data{}/config", real.display())),
        PathBuf::from(format!("/System/Volumes/Data{}", around.display())),
        real.join("run/../config"),
    ];
    for (at, root) in roots.iter().enumerate() {
        let request = wanted(&mut system, &format!("run-root-{at}"), root);
        assert_eq!(
            refused(&mut system, "run.submit", request),
            "ERR_PATH_PROTECTED",
            "{}",
            root.display()
        );
    }
    // A folder beside it is a project like any other, also one whose name begins the same.
    let beside = around.join("σπίτι-έργο");
    std::fs::create_dir(&beside).unwrap();
    run_in(&mut system, RUN, &beside, "accept_edits");
    assert_eq!(
        writes(&mut system, RUN, &beside.join("σημείωση.md")),
        "allow"
    );
}

/// The kernel lays the files of a plugin there while it judges them, and starts a kernel for them with a home and tokens of its own. A run
/// that works in the whole folder could change them meanwhile.
#[test]
fn no_run_works_in_the_folder_for_temporary_files_or_around_it() {
    let home = Home::new();
    let around = folder(&home, "γύρω");
    let temporary = folder(&home, "γύρω/πρόχειρα");
    let _kernel = spawn_at(&home.path(), &[("TMPDIR", temporary.to_str().unwrap())]);
    wait_for_socket(&home.socket());
    let mut system = home.system();
    let link = home.marker("δεσμός");
    symlink(&temporary, &link).unwrap();
    let as_data = PathBuf::from(format!("/System/Volumes/Data{}", temporary.display()));
    for (at, root) in [&temporary, &around, &link, &as_data]
        .into_iter()
        .enumerate()
    {
        let request = wanted(&mut system, &format!("run-root-{at}"), root);
        assert_eq!(
            refused(&mut system, "run.submit", request),
            "ERR_PATH_PROTECTED",
            "{}",
            root.display()
        );
    }
    // A folder in it is a project like any other. Many programs make one there to try something.
    let inside = folder(&home, "γύρω/πρόχειρα/έργο");
    run_in(&mut system, RUN, &inside, "accept_edits");
    assert_eq!(writes(&mut system, RUN, &inside.join("α.md")), "allow");
}

/// The folder was harmless when the run was made.
#[test]
fn a_folder_that_leads_into_the_app_home_later_is_no_project_any_more() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let config = home.path().join("config").canonicalize().unwrap();
    let was_there = folder(&home, "έργο");
    let was_not = home.marker("αργότερα");
    run_in(&mut system, "run-there", &was_there, "accept_edits");
    run_in(&mut system, "run-not", &was_not, "accept_edits");
    std::fs::remove_dir(&was_there).unwrap();
    for (run, root) in [("run-there", &was_there), ("run-not", &was_not)] {
        symlink(&config, root).unwrap();
        for file in [root.join("sandbox.json"), config.join("sandbox.json")] {
            let judged = writes(&mut system, run, &file);
            assert!(judged.starts_with("ERR_PATH_"), "{run}: {judged}");
        }
        let request = json!({"command_id": "cmd-q", "run_id": run, "lease_epoch": 0,
                             "request": shell("cp a b"), "wall_ms": 60_000});
        for method in ["trust.approval_create", "trust.run_sandboxed"] {
            let code = refused(&mut system, method, request.clone());
            assert!(code.starts_with("ERR_PATH_"), "{method}: {code}");
        }
    }
    assert!(!config.join("sandbox.json").exists());
}

/// Another run can change what a name leads to, when the name goes through its project. The run and the yes of the person are for the
/// folder of then.
#[test]
fn a_run_stays_in_the_folder_that_it_was_made_for() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let mut system = home.system();
    let (first, second) = (folder(&home, "πρώτο"), folder(&home, "δεύτερο"));
    for place in [&first, &second] {
        std::fs::write(place.join("notes.md"), "γραμμή\n").unwrap();
    }
    let current = home.marker("τρέχον");
    symlink(&first, &current).unwrap();
    let lease = run_in(&mut system, RUN, &current, "accept_edits");
    assert_eq!(writes(&mut system, RUN, &first.join("α.md")), "allow");

    let text = "cp notes.md αντίγραφο.md";
    let question = ok(
        &mut system,
        "trust.approval_create",
        wish("cmd-q", lease, "sh φτιάξε.sh"),
    );
    let bound = &question["approval"]["payload"]["folder"];
    let meta = std::fs::metadata(&first).unwrap();
    use std::os::unix::fs::MetadataExt;
    assert_eq!(
        bound,
        &json!({"path": first, "device": meta.dev().to_string(), "inode": meta.ino().to_string()}),
        "{question}"
    );

    // The link leads to another folder.
    std::fs::remove_file(&current).unwrap();
    symlink(&second, &current).unwrap();
    assert_eq!(
        writes(&mut system, RUN, &second.join("α.md")),
        "ERR_PATH_CHANGED"
    );
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            wish("cmd-1", lease, text)
        ),
        "ERR_PATH_CHANGED"
    );
    assert!(!second.join("αντίγραφο.md").exists());

    // The way is the old one again, and at its end stands another folder with the name of the old one.
    std::fs::remove_file(&current).unwrap();
    symlink(&first, &current).unwrap();
    assert_eq!(writes(&mut system, RUN, &first.join("α.md")), "allow");
    std::fs::rename(&first, home.marker("παλιό")).unwrap();
    std::fs::rename(&second, &first).unwrap();
    assert_eq!(
        writes(&mut system, RUN, &first.join("α.md")),
        "ERR_PATH_CHANGED"
    );

    // A new start of the kernel knows it too.
    kernel.stop();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    assert_eq!(
        writes(&mut system, RUN, &first.join("α.md")),
        "ERR_PATH_CHANGED"
    );
}

/// The chain of the second review: a command of one run turns the folder of another run into a link to the settings of the owner.
#[test]
fn a_command_of_one_run_cannot_move_another_run_to_the_settings() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let inner = root.join("μέρος");
    std::fs::create_dir(&inner).unwrap();
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let config = home.path().join("config").canonicalize().unwrap();
    session(&mut system, "sess-inner", "tui");
    let mut other = contract(
        "run-inner",
        "sess-inner",
        inner.to_str().unwrap(),
        json!({}),
    );
    other["mode"] = json!("accept_edits");
    submit(&mut system, other, json!({}));
    let text = format!("mv μέρος παλιό && ln -s '{}' μέρος", config.display());
    let mut request = wish("cmd-1", lease, &text);
    request["approval_id"] = approved(&home, "cmd-q", lease, &text);
    let answer = ok(&mut system, "trust.run_sandboxed", request);
    assert_eq!(answer["code"], json!(0), "{answer}");
    assert_eq!(inner.canonicalize().unwrap(), config);
    for file in [inner.join("sandbox.json"), config.join("sandbox.json")] {
        assert_eq!(
            writes(&mut system, "run-inner", &file),
            "ERR_PATH_PROTECTED",
            "{}",
            file.display()
        );
    }
}

/// Git as whoever makes the project of a test.
fn git(folder: &Path, words: &[&str]) -> String {
    let done = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@localhost", "-C"])
        .arg(folder)
        .args(words)
        .output()
        .unwrap();
    assert!(done.status.success(), "{done:?}");
    String::from_utf8(done.stdout).unwrap()
}

/// The data of a worktree lies beside the main checkout, and most work of an agent happens in a worktree. A command reads that data and
/// changes nothing in it, because the kernel makes the commit (plan, Appendix B).
#[test]
fn a_command_in_a_worktree_can_ask_git_and_changes_none_of_its_data() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let main = folder(&home, "κύριο");
    std::fs::write(main.join("a.txt"), "ένα\n").unwrap();
    // The rules read the text of a command and not what a program of the project does. The sandbox has to hold that.
    let look = format!(
        "git log --format=%s && git status --short; echo δύο > b.txt; git add b.txt; echo add $?; git tag νέο; echo tag $?\n\
         echo x >> '{0}/.git/config'; echo config $?; cat '{0}/a.txt'; echo cat $?\n",
        main.display()
    );
    std::fs::write(main.join("look.sh"), look).unwrap();
    git(&main, &["init", "-q", "-b", "main"]);
    git(&main, &["add", "."]);
    git(&main, &["commit", "-q", "-m", "πρώτο"]);
    let tree = home.marker("αντίγραφο");
    let words = [
        "worktree",
        "add",
        "-q",
        "-b",
        "side",
        tree.to_str().unwrap(),
    ];
    git(&main, &words);
    let tree = tree.canonicalize().unwrap();
    let lease = run_in(&mut system, RUN, &tree, "accept_edits");
    let config = std::fs::read(main.join(".git/config")).unwrap();
    let text = "sh look.sh";
    let mut request = wish("cmd-1", lease, text);
    request["approval_id"] = approved(&home, "cmd-q", lease, text);
    let answer = ok(&mut system, "trust.run_sandboxed", request);
    let said = text_of(&mut system, &answer["stdout"]);
    let lines: Vec<&str> = said.lines().collect();
    assert_eq!(lines.first(), Some(&"πρώτο"), "{said} {answer}");
    for name in ["add", "tag", "config", "cat"] {
        let refused = lines
            .iter()
            .any(|line| line.starts_with(&format!("{name} ")))
            && !lines.contains(&format!("{name} 0").as_str());
        assert!(refused, "{name}: {said}");
    }
    assert!(
        !said.contains("ένα"),
        "the files of the main checkout stay closed: {said}"
    );
    assert_eq!(std::fs::read(main.join(".git/config")).unwrap(), config);
    assert_eq!(git(&main, &["tag", "--list"]), "");
    assert_eq!(git(&tree, &["status", "--short"]), "?? b.txt\n");
}

/// A command reads everything below an opened folder of tools as long as it runs. A project that begins there meanwhile would be open to
/// it, with its `.env`, and a program of that project would run under a name of the owner's `PATH`.
#[test]
fn no_project_begins_in_a_folder_that_a_command_has_open() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = folder(&home, "εργαλεία/δέντρο")
        .parent()
        .unwrap()
        .to_path_buf();
    let programs = folder(&home, "προγράμματα/bin");
    let results = folder(&home, "αποτελέσματα");
    let settings =
        json!({"tools": [tools], "path": [programs, "/usr/bin", "/bin"], "results": results});
    home.config("sandbox.json", &settings.to_string());
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let text = "echo > τρέχει; while [ ! -e τέλος ]; do sleep 0.1; done";
    let mut request = wish("cmd-1", lease, text);
    request["approval_id"] = approved(&home, "cmd-q", lease, text);
    let mut waiting = home.system();
    let places = [
        tools.join("δέντρο"),
        tools.clone(),
        programs.clone(),
        // It holds a folder of `PATH`.
        programs.parent().unwrap().to_path_buf(),
        results.join("δεν υπάρχει ακόμη"),
        // Another spelling of the folder.
        tools.join("δε\u{301}ντρο"),
    ];
    std::thread::scope(|scope| {
        let command = scope.spawn(|| ok(&mut waiting, "trust.run_sandboxed", request));
        wait_for(&root.join("τρέχει"));
        let mut codes = Vec::new();
        for (at, place) in places.iter().enumerate() {
            let wanted = wanted(&mut system, &format!("run-new-{at}"), place);
            let answer = system.call("run.submit", wanted);
            codes.push(answer["error"]["data"]["code"].clone());
        }
        let beside = wanted(&mut system, "run-beside", &folder(&home, "άλλο"));
        let beside = system.call("run.submit", beside);
        // Whatever came of it, the command has to end.
        std::fs::write(root.join("τέλος"), "").unwrap();
        assert_eq!(command.join().unwrap()["end"], json!("exited"));
        assert_eq!(codes, vec![json!("ERR_PAUSED"); places.len()]);
        assert!(beside.get("result").is_some(), "{beside}");
    });
    // The same request is good as soon as the command has ended.
    let contract = contract(
        "run-new-0",
        "sess-run-new-0",
        places[0].to_str().unwrap(),
        json!({}),
    );
    submit(&mut system, contract, json!({}));
    // From now on it is a project, so no command gets it.
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            wish("cmd-2", lease, "cat notes.md")
        ),
        "ERR_SETTINGS_INVALID"
    );
}

/// Somebody has a session in a home as a whole. No run works there, and all tools of the owner lie below it, so it closes nothing. Every
/// other folder is a project whose files a run can write, also a private place of the system like the one of Homebrew.
#[test]
fn a_session_in_a_home_closes_nothing_and_one_in_another_private_place_does() {
    let home = Home::new();
    home.calm();
    let own = folder(&home, "σπίτι");
    let tools = folder(&home, "σπίτι/εργαλεία");
    let root = project(&home);
    let value = json!({"tools": [tools], "path": [tools, "/usr/bin", "/bin"]});
    home.config("sandbox.json", &value.to_string());
    let mut kernel = start_on_machine(&home, &[("HOME", own.to_str().unwrap())]);
    let mut system = home.system();
    let lease = run_in(&mut system, RUN, &root, "ask");
    // What a new command says after a session was opened in this folder.
    let after = |system: &mut Client, id: &str, place: &str| {
        let session = json!({"session_id": format!("sess-{id}"), "surface": "tui", "mode": "ask",
                             "model_profile": "default", "project_id": "proj-gamma", "repo_root": place});
        ok(system, "ledger.session_create", session);
        let answer = system.call("trust.run_sandboxed", wish(id, lease, "cat notes.md"));
        answer["error"]["data"]["code"].clone()
    };
    for (id, place) in [("cmd-home", own.to_str().unwrap()), ("cmd-top", "/")] {
        assert_eq!(after(&mut system, id, place), Value::Null, "{place}");
    }
    // Nor does a run that somebody has made there.
    let there = wanted(&mut system, "run-there", &own);
    ok(&mut system, "run.submit", there);
    let answer = system.call(
        "trust.run_sandboxed",
        wish("cmd-run", lease, "cat notes.md"),
    );
    assert_eq!(answer["error"], Value::Null, "{answer}");
    kernel.stop();
    // Now the home is the one of whoever runs this test, and the temporary folders of the system are no part of it.
    let _kernel = start_calm(&home);
    let code = after(&mut home.system(), "cmd-private", "/private/var/folders");
    assert_eq!(code, json!("ERR_SETTINGS_INVALID"));
}
