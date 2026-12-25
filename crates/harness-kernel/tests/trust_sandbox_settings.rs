//! `config/sandbox.json`: what the owner opens for every command of a run beside its project, and what this can never open.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    PROJECT, assert_unchanged, contract, ok, project, refused, run_in, shell, start_calm, state,
    submit,
};
use common::sandbox::{RUN, approved, text_of, wish};
use common::{Client, Home};
use serde_json::{Value, json};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

/// A folder beside the app home and the project, with one file.
fn folder(home: &Home, name: &str) -> PathBuf {
    let folder = home.marker(name);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("λέξεις.txt"), format!("από {name}\n")).unwrap();
    folder.canonicalize().unwrap()
}

/// Tools of the owner: a word list, and a program under a name that the system does not have.
fn tools(home: &Home) -> PathBuf {
    let tools = folder(home, "εργαλεία");
    symlink("/bin/cat", tools.join("δείξε")).unwrap();
    tools
}

fn settings(home: &Home, value: &Value) {
    home.config("sandbox.json", &value.to_string());
}

/// Runs a command that the owner has said yes to, and gives its output.
fn output(home: &Home, system: &mut Client, id: &str, lease: i64, text: &str) -> (Value, String) {
    let mut request = wish(id, lease, text);
    request["approval_id"] = approved(home, &format!("{id}-q"), lease, text);
    let answer = ok(system, "trust.run_sandboxed", request);
    let out = text_of(system, &answer["stdout"]);
    (answer["code"].clone(), out)
}

#[test]
fn without_the_file_a_command_has_the_programs_of_the_system_and_nothing_else() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let text = format!("cat '{}/λέξεις.txt'; echo \"$PATH\"", tools.display());
    let (_, out) = output(&home, &mut system, "cmd-1", lease, &text);
    assert_eq!(out, "/usr/bin:/bin:/usr/sbin:/sbin\n");
}

#[test]
fn a_command_reads_and_runs_the_tools_of_the_owner_and_cannot_change_them() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    // A folder of `PATH` that is not there is nothing unusual.
    settings(
        &home,
        &json!({"tools": [tools], "path": [tools, "/usr/bin", "/bin", "/opt/λείπει/bin"],
                "environment": {"LANG": "el_GR.UTF-8", "NODE_ENV": "test", "VIRTUAL_ENV": tools}}),
    );
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let text = format!(
        "δείξε '{}/λέξεις.txt'; echo \"$LANG $NODE_ENV\"",
        tools.display()
    );
    let (_, out) = output(&home, &mut system, "cmd-1", lease, &text);
    assert_eq!(out, "από εργαλεία\nel_GR.UTF-8 test\n");
    // The rules cannot see where this goes, so the sandbox has to hold.
    let text = "cp notes.md \"$VIRTUAL_ENV/λέξεις.txt\"";
    let (code, _) = output(&home, &mut system, "cmd-2", lease, text);
    assert_ne!(code, json!(0));
    let words = std::fs::read_to_string(tools.join("λέξεις.txt")).unwrap();
    assert_eq!(words, "από εργαλεία\n");
}

/// A run of another project, with its folder.
fn other_project(home: &Home, system: &mut Client) -> (PathBuf, i64) {
    let root = folder(home, "άλλο έργο");
    let session = json!({"session_id": "sess-other", "surface": "tui", "mode": "accept_edits",
                         "model_profile": "default", "project_id": "proj-beta"});
    ok(system, "ledger.session_create", session);
    let mut contract = contract("run-other", "sess-other", root.to_str().unwrap(), json!({}));
    contract["project"]["project_id"] = json!("proj-beta");
    contract["mode"] = json!("accept_edits");
    let run = submit(system, contract, json!({}));
    (root, run["run"]["lease_epoch"].as_i64().unwrap())
}

#[test]
fn each_project_has_a_folder_of_its_own_for_results_that_stays() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let results = home.marker("αποτελέσματα");
    std::fs::create_dir(&results).unwrap();
    settings(&home, &json!({"results": results}));
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let keep = "mkdir -p \"$XDG_CACHE_HOME\"; echo μία > \"$XDG_CACHE_HOME/μέτρηση\"";
    assert_eq!(output(&home, &mut system, "cmd-1", lease, keep).0, json!(0));
    let look = "cat \"$XDG_CACHE_HOME/μέτρηση\"";
    assert_eq!(output(&home, &mut system, "cmd-2", lease, look).1, "μία\n");
    let own: Vec<PathBuf> = std::fs::read_dir(&results)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    let [own] = own.as_slice() else {
        panic!("one project, one folder: {own:?}");
    };
    assert_eq!(own.metadata().unwrap().permissions().mode() & 0o777, 0o700);

    // Another project has another one, and does not see the first.
    let (_, lease) = other_project(&home, &mut system);
    let text = format!("ls \"$XDG_CACHE_HOME\"; ls '{}'", own.display());
    let mut request = wish("cmd-3", lease, &text);
    request["run_id"] = json!("run-other");
    let question = ok(&mut system, "trust.approval_create", request.clone());
    let approval = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        common::machine::decision(&approval, true, 0),
    );
    request["command_id"] = json!("cmd-4");
    request["approval_id"] = approval;
    let answer = ok(&mut system, "trust.run_sandboxed", request);
    assert_ne!(answer["code"], json!(0));
    assert_eq!(answer["stdout"]["bytes"], json!(0), "{answer}");
    assert_eq!(std::fs::read_dir(&results).unwrap().count(), 2);
}

/// What the kernel says to a command under these settings. Nothing is written down when it refuses.
fn verdict(home: &Home, system: &mut Client, lease: i64, value: &Value) -> String {
    settings(home, value);
    let before = state(home);
    let code = refused(
        system,
        "trust.run_sandboxed",
        wish("cmd-no", lease, "cat notes.md"),
    );
    assert_unchanged(home, &before);
    code
}

#[test]
fn no_setting_opens_the_app_home_a_place_with_keys_or_a_place_of_a_project() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let (other, _) = other_project(&home, &mut system);
    std::fs::create_dir(other.join("bin")).unwrap();
    let app = home.path().canonicalize().unwrap();
    let link = home.marker("δεσμός");
    symlink(&other, &link).unwrap();
    let above = app.parent().unwrap().to_path_buf();
    let lease = run_in(&mut system, RUN, &root, "ask");
    let places: [&Path; 9] = [
        &app,
        &app.join("store"),
        &app.join("config"),
        &above,
        &other,
        &other.join("bin"),
        &link,
        &root.join("src"),
        Path::new("/Library/Keychains"),
    ];
    for place in places {
        for value in [json!({"tools": [place]}), json!({"results": place})] {
            assert_eq!(
                verdict(&home, &mut system, lease, &value),
                "ERR_SETTINGS_INVALID",
                "{value}"
            );
        }
    }
    // A tool that a project can write is a program that nobody has judged.
    for place in [
        root.as_path(),
        &root.join("νέο/bin"),
        // Where this leads shows only once somebody has made the folder in the middle.
        &home
            .marker("λείπει/..")
            .join(root.strip_prefix(root.parent().unwrap()).unwrap()),
        &other.join("bin"),
        &link,
        &app,
    ] {
        let value = json!({"path": ["/usr/bin", place]});
        assert_eq!(
            verdict(&home, &mut system, lease, &value),
            "ERR_SETTINGS_INVALID",
            "{value}"
        );
    }
    // Nor do the tools show what other projects keep.
    let results = folder(&home, "αποτελέσματα");
    std::fs::create_dir(results.join("bin")).unwrap();
    for value in [
        json!({"results": results, "tools": [results]}),
        json!({"results": results, "tools": [results.join("bin")]}),
        json!({"results": results, "path": [results.join("bin")]}),
    ] {
        assert_eq!(
            verdict(&home, &mut system, lease, &value),
            "ERR_SETTINGS_INVALID",
            "{value}"
        );
    }
}

#[test]
fn a_file_that_does_not_count_stops_commands_and_nothing_else() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let secret = format!("{}{}", "sk-example-", "q8".repeat(12));
    ok(
        &mut home.owner(),
        "trust.secret_set",
        json!({"name": "a.key", "value": secret}),
    );
    let shapes = [
        json!({"tool": ["/usr/bin"]}),
        json!({"tools": ["εργαλεία"]}),
        json!({"tools": [home.marker("λείπει")]}),
        json!({"results": home.marker("λείπει")}),
        json!({"path": ["."]}),
        json!({"path": [""]}),
        json!({"path": ["/usr/bin:/tmp"]}),
        json!({"environment": {"PATH": "/usr/bin"}}),
        json!({"environment": {"LANG": secret}}),
        json!({"environment": {"DYLD_INSERT_LIBRARIES": "/usr/lib/x.dylib"}}),
        json!({"environment": {"HOME": "/Users/example"}}),
        json!({"environment": {"API_TOKEN": "x"}}),
    ];
    for value in shapes {
        let code = verdict(&home, &mut system, lease, &value);
        // The list of the variables belongs to the sandbox.
        let is_known = code == "ERR_SETTINGS_INVALID" || code == "ERR_SANDBOX_SPEC";
        assert!(is_known, "{value}: {code}");
    }
    // Somebody else could have written it.
    settings(&home, &json!({}));
    let file = home.path().join("config/sandbox.json");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o666)).unwrap();
    assert_eq!(
        refused(
            &mut system,
            "trust.run_sandboxed",
            wish("cmd-no", lease, "cat notes.md")
        ),
        "ERR_SETTINGS_INVALID"
    );
    let ask = json!({"run_id": RUN, "request": shell("cat notes.md")});
    assert_eq!(
        ok(&mut system, "trust.check_permission", ask)["verdict"],
        json!("allow")
    );
    std::fs::remove_file(&file).unwrap();
    ok(
        &mut system,
        "trust.run_sandboxed",
        wish("cmd-yes", lease, "cat notes.md"),
    );
}

#[test]
fn a_yes_is_a_yes_to_the_settings_of_then() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let text = "cp notes.md αντίγραφο.md";
    settings(&home, &json!({"environment": {"LANG": "C"}}));
    let mut request = wish("cmd-1", lease, text);
    request["approval_id"] = approved(&home, "cmd-q", lease, text);
    settings(
        &home,
        &json!({"environment": {"LANG": "C"}, "tools": [tools]}),
    );
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(!root.join("αντίγραφο.md").exists());
}

/// A run changes what lies in its project. A link there would open every folder that the run likes, and so would a place in another
/// folder of the same project.
#[test]
fn no_setting_goes_through_a_place_that_a_run_can_change() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    let results = folder(&home, "αποτελέσματα");
    let inside = root.join("εργαλεία");
    symlink(&tools, &inside).unwrap();
    symlink(&results, root.join("αποτελέσματα")).unwrap();
    let outside = home.marker("δεσμός");
    symlink(&inside, &outside).unwrap();
    // Its text goes into the project and out again, and there a link of the run can stand in the place of `src`.
    let and_back = home.marker("μέσα και έξω");
    symlink("έργο/src/../../εργαλεία", &and_back).unwrap();
    let worktree = folder(&home, "δεύτερο δέντρο");
    let session = json!({"session_id": "sess-tree", "surface": "tui", "mode": "ask", "model_profile": "default",
                         "project_id": PROJECT, "worktree_path": worktree});
    ok(&mut system, "ledger.session_create", session);
    let lease = run_in(&mut system, RUN, &root, "ask");
    for value in [
        json!({"tools": [inside]}),
        json!({"tools": [outside]}),
        json!({"tools": [and_back]}),
        json!({"tools": [tools], "path": [and_back]}),
        json!({"tools": [worktree]}),
        json!({"results": root.join("αποτελέσματα")}),
        json!({"results": worktree}),
        json!({"tools": [tools], "path": [inside]}),
        json!({"tools": [tools], "path": [outside]}),
        json!({"path": [worktree.join("bin")]}),
    ] {
        assert_eq!(
            verdict(&home, &mut system, lease, &value),
            "ERR_SETTINGS_INVALID",
            "{value}"
        );
    }
}

/// Another spelling of a place is the same place, and a place becomes closed when somebody opens a project there.
#[test]
fn another_spelling_and_a_later_project_close_a_place_too() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    let lease = run_in(&mut system, RUN, &root, "ask");
    let folder_of_root = root.parent().unwrap();
    // `έργο` with its accent as a letter of its own, and in capitals.
    for name in ["ε\u{301}ργο", "ΈΡΓΟ"] {
        let place = folder_of_root.join(name).join("src");
        for value in [json!({"tools": [place]}), json!({"path": [place]})] {
            assert_eq!(
                verdict(&home, &mut system, lease, &value),
                "ERR_SETTINGS_INVALID",
                "{value}"
            );
        }
    }
    let value = json!({"tools": [tools], "path": [tools, "/bin"]});
    settings(&home, &value);
    ok(
        &mut system,
        "trust.run_sandboxed",
        wish("cmd-1", lease, "cat notes.md"),
    );
    let session = json!({"session_id": "sess-later", "surface": "tui", "mode": "ask", "model_profile": "default",
                         "project_id": "proj-later", "repo_root": tools});
    ok(&mut system, "ledger.session_create", session);
    assert_eq!(
        verdict(&home, &mut system, lease, &value),
        "ERR_SETTINGS_INVALID"
    );
}

/// What is not there now could be made later by a command that runs beside this one, under a name that nobody has judged.
#[test]
fn a_folder_of_path_that_is_not_there_is_left_out() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let tools = tools(&home);
    symlink(root.join("νέο"), tools.join("του έργου")).unwrap();
    symlink(home.marker("νέο"), tools.join("τρέχον")).unwrap();
    symlink("/usr/bin", tools.join("σύστημα")).unwrap();
    let lease = run_in(&mut system, RUN, &root, "accept_edits");
    let missing = ["λείπει", "τρέχον", "τρέχον/bin"].map(|name| tools.join(name));
    let [first, second, third] = &missing;
    settings(
        &home,
        &json!({"tools": [tools], "path": [first, tools.join("σύστημα"), second, third, "/bin"]}),
    );
    let text = "mkdir νέο; echo \"$PATH\"";
    let (_, out) = output(&home, &mut system, "cmd-1", lease, text);
    assert_eq!(out, "/usr/bin:/bin\n");
    // One that leads into the project says something that the owner did not mean, whether its end is there or not.
    for name in ["του έργου", "του έργου/bin"] {
        let value = json!({"tools": [tools], "path": [tools.join(name), "/bin"]});
        assert_eq!(
            verdict(&home, &mut system, lease, &value),
            "ERR_SETTINGS_INVALID"
        );
    }
    // An empty `PATH` would mean the folder in which the command starts.
    assert_eq!(
        verdict(&home, &mut system, lease, &json!({"path": [first]})),
        "ERR_SETTINGS_INVALID"
    );
}

/// The person has seen which folder is opened. The same name can lead to another one afterwards.
#[test]
fn a_yes_is_a_yes_to_the_folders_of_then() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let (first, second) = (tools(&home), folder(&home, "άλλα"));
    let current = home.marker("τρέχον");
    symlink(&first, &current).unwrap();
    settings(&home, &json!({"tools": [current]}));
    let lease = run_in(&mut system, RUN, &root, "ask");
    let text = "cp notes.md αντίγραφο.md";
    let question = ok(
        &mut system,
        "trust.approval_create",
        wish("cmd-q", lease, text),
    );
    assert_eq!(
        question["approval"]["payload"]["sandbox"]["tools"],
        json!([first]),
        "{question}"
    );
    let approval = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        common::machine::decision(&approval, true, 0),
    );
    std::fs::remove_file(&current).unwrap();
    symlink(&second, &current).unwrap();
    let mut request = wish("cmd-1", lease, text);
    request["approval_id"] = approval;
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", request),
        "ERR_APPROVAL_DRIFT"
    );
    assert!(!root.join("αντίγραφο.md").exists());
}

#[test]
fn a_run_that_only_plans_gets_no_folder_for_results() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    let root = project(&home);
    let results = home.marker("αποτελέσματα");
    std::fs::create_dir(&results).unwrap();
    settings(&home, &json!({"results": results}));
    let lease = run_in(&mut system, RUN, &root, "plan");
    ok(
        &mut system,
        "trust.run_sandboxed",
        wish("cmd-1", lease, "cat notes.md"),
    );
    assert_eq!(std::fs::read_dir(&results).unwrap().count(), 0);
}
