//! Programs of servers of tools that get a stored key of the owner (plan M8.2, H4, D218). The kernel asks, starts them outside of the sandbox and
//! carries their bytes, and nobody else has the key. Each program is a small script of the test, and each key is made up.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::code::{killed, listen, say};
use common::machine::{decision, ok, refused, start_with_vault};
use common::messages::{stands_in_a_file, submit};
use common::sandbox::RUN;
use common::{Client, Home};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

/// Answers each line with what it is asked for.
const TALKER: &str = "trap 'echo > \"$HOME/heard\"; exit' TERM\n\
    while read -r what rest; do case $what in \
    say) printf '%s' \"$rest\";; \
    key) printf '%s' \"$TICKETS_KEY\";; \
    length) printf '%s' \"${#TICKETS_KEY}\";; \
    names) env | cut -d= -f1 | sort | tr '\\n' ' ';; \
    region) printf '%s' \"$REGION\";; \
    where) pwd -P;; \
    child) (trap '' TERM; exec sleep 300) & printf '%s' $!;; \
    deaf) echo ' .'; while :; do sleep 1; done;; \
    leave) exit 3;; \
    complain) printf '%s is wrong' \"$TICKETS_KEY\" >&2; exit 4;; \
    esac; echo ' .'; done; echo bye";

/// Put together at run time, and in no file of the test.
fn key() -> String {
    ["key", "tickets", "Zx81QvLm2Rk09pTqWe"].join("-")
}

/// The program lies beside the home, where no run works.
fn talker(home: &Home) -> String {
    let place = home.marker("talker");
    if !place.exists() {
        fs::write(&place, format!("#!/bin/sh\n{TALKER}\n")).unwrap();
        fs::set_permissions(&place, fs::Permissions::from_mode(0o700)).unwrap();
    }
    place.canonicalize().unwrap().to_str().unwrap().to_owned()
}

fn entry(home: &Home) -> Value {
    json!({
        "command": talker(home), "args": ["--quiet"], "env": {"REGION": "Attica"}, "keys": {"TICKETS_KEY": "tickets"}
    })
}

fn write(home: &Home, entry: &Value) {
    let file = json!({"mcpServers": {"tickets": entry, "other": {"command": "other-server"}}});
    home.config("mcp.json", &file.to_string());
}

/// The command of an entry, as a run asks for it.
fn request(entry: &Value) -> Value {
    let words = entry["args"].as_array().cloned().unwrap_or_default();
    let argv: Vec<Value> = std::iter::once(entry["command"].clone())
        .chain(words)
        .collect();
    json!({"permission": "process_exec", "tool_class": "mcp", "target": "tickets", "command": {"argv": argv}})
}

fn wish(id: &str, entry: &Value) -> Value {
    json!({"command_id": id, "run_id": RUN, "lease_epoch": 0, "request": request(entry)})
}

/// The question of the kernel, and the answer of the owner to it.
fn yes(home: &Home, id: &str, entry: &Value) -> (Value, String) {
    let question = ok(&mut home.system(), "trust.approval_create", wish(id, entry));
    let approval_id = question["approval"]["approval_id"].clone();
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval_id, true, 0),
    );
    let summary = question["approval"]["summary"].as_str().unwrap().to_owned();
    (approval_id, summary)
}

fn start_of(entry: &Value, approval_id: &Value) -> Value {
    json!({"run_id": RUN, "lease_epoch": 0, "request": request(entry), "approval_id": approval_id})
}

fn started(home: &Home, id: &str) -> (Client, Value) {
    let (approval_id, _) = yes(home, id, &entry(home));
    let mut system = home.system();
    let begun = ok(
        &mut system,
        "mcp.open_program",
        start_of(&entry(home), &approval_id),
    );
    (system, begun["server_id"].clone())
}

fn asked(client: &mut Client, server: &Value, text: &str) -> String {
    say(client, server, &format!("{text}\n"));
    let (said, _) = listen(client, server, |said, _| said.ends_with(" .\n"));
    said.trim_end_matches(" .\n").trim().to_owned()
}

/// A home with the key, the file of the owner and a run.
fn world(home: &Home, project: &Path) -> common::Kernel {
    let kernel = start_with_vault(home, &[]);
    let wish = json!({"name": "tickets", "value": key()});
    ok(&mut home.owner(), "trust.secret_set", wish);
    write(home, &entry(home));
    // In this mode a rule can allow a command.
    submit(home, project, RUN, |contract| {
        contract["mode"] = json!("accept_edits");
    });
    kernel
}

fn is_there(pid: &str) -> bool {
    let list = std::process::Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .unwrap();
    let state = String::from_utf8_lossy(&list.stdout).trim().to_owned();
    // One that has ended and that nobody has collected yet runs no more.
    !state.is_empty() && !state.starts_with('Z')
}

fn is_gone_soon(pid: &str) -> bool {
    let until = Instant::now() + Duration::from_secs(30);
    while is_there(pid) {
        if Instant::now() > until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    true
}

#[test]
fn a_program_gets_the_key_after_the_yes_of_the_owner_and_nobody_else_has_it() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = world(&home, project.path());
    let (approval_id, summary) = yes(&home, "ask-1", &entry(&home));
    let command = format!("[\"{}\",\"--quiet\"]", talker(&home));
    for part in [
        "MCP server \"tickets\"",
        "outside of the sandbox",
        "your key \"tickets\" as TICKETS_KEY",
        "whatever you can, and give the key to anybody",
        "REGION=\"Attica\"",
        &command,
    ] {
        assert!(summary.contains(part), "{part}: {summary}");
    }
    let mut system = home.system();
    let begun = ok(
        &mut system,
        "mcp.open_program",
        start_of(&entry(&home), &approval_id),
    );
    let server = begun["server_id"].clone();
    assert_eq!(asked(&mut system, &server, "say καλημέρα"), "καλημέρα");
    assert_eq!(asked(&mut system, &server, "region"), "Attica");
    assert_eq!(
        asked(&mut system, &server, "length"),
        key().len().to_string(),
        "it has the whole key"
    );
    assert_eq!(asked(&mut system, &server, "key"), "*".repeat(key().len()));
    // Nothing of the kernel is handed on. A shell adds some names of its own.
    let own = ["HOME", "LANG", "PATH", "REGION", "TICKETS_KEY", "TMPDIR"];
    let of_a_shell = ["OLDPWD", "PWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"];
    let names = asked(&mut system, &server, "names");
    let names: Vec<&str> = names
        .split_whitespace()
        .filter(|name| !of_a_shell.contains(name))
        .collect();
    assert_eq!(names, own);
    // Not in the project, where a file could say what a package manager takes for the program.
    let place = home
        .path()
        .canonicalize()
        .unwrap()
        .join("run/servers/tickets");
    assert_eq!(
        asked(&mut system, &server, "where"),
        place.to_str().unwrap()
    );
    // One yes is one start.
    let again = refused(
        &mut system,
        "mcp.open_program",
        start_of(&entry(&home), &approval_id),
    );
    assert_eq!(again, "ERR_COMMAND_CONFLICT");
    // Nobody reads the last words of a program with the key in them.
    say(&mut system, &server, "complain\n");
    let (_, last) = listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    let why = last["why"].as_str().unwrap();
    assert!(why.contains("is wrong") && !why.contains(&key()), "{why}");
    let review = ok(&mut system, "run.review", json!({"run_id": RUN}));
    assert!(!review.to_string().contains(&key()));
    assert_eq!(
        review["effects"][0]["state"],
        json!("confirmed"),
        "{review}"
    );
    kernel.stop();
    assert!(!stands_in_a_file(&home.path(), &key()));
}

#[test]
fn without_a_yes_to_exactly_this_nothing_starts() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = world(&home, project.path());
    // A rule that allows the command counts on the sandbox, and here is none.
    let rule = format!(
        "version = 1\npolicy_version = \"1.0.0\"\n[[command]]\nid = \"mine\"\ndecision = \"allow\"\nprefix = [{0}]\nreason = \"mine\"\nmatch = [{0}]\nnot_match = [\"ls\"]\n",
        json!(talker(&home)),
    );
    home.config("rules.toml", &rule);
    let mut system = home.system();
    let judged = ok(
        &mut system,
        "trust.check_permission",
        json!({"run_id": RUN, "request": request(&entry(&home))}),
    );
    assert_eq!(judged["verdict"], json!("allow"), "{judged}");
    let mut plain = start_of(&entry(&home), &Value::Null);
    plain.as_object_mut().unwrap().remove("approval_id");
    assert_eq!(
        refused(&mut system, "mcp.open_program", plain),
        "ERR_APPROVAL_REQUIRED"
    );
    // A question that nobody has answered, and a no.
    let question = ok(
        &mut system,
        "trust.approval_create",
        wish("ask-1", &entry(&home)),
    );
    let approval_id = question["approval"]["approval_id"].clone();
    let start = start_of(&entry(&home), &approval_id);
    assert_eq!(
        refused(&mut system, "mcp.open_program", start.clone()),
        "ERR_APPROVAL_REQUIRED"
    );
    ok(
        &mut home.owner(),
        "trust.approval_resolve",
        decision(&approval_id, false, 0),
    );
    assert_eq!(
        refused(&mut system, "mcp.open_program", start),
        "ERR_DENIED"
    );
    // The owner has changed the file after the yes.
    let (approval_id, _) = yes(&home, "ask-2", &entry(&home));
    for (member, value) in [
        ("keys", json!({"TICKETS_KEY": "other"})),
        ("keys", json!({"OTHER_KEY": "tickets"})),
        ("env", json!({"REGION": "Crete"})),
        ("env", json!({})),
    ] {
        let mut changed = entry(&home);
        changed[member] = value;
        write(&home, &changed);
        let answer = refused(
            &mut system,
            "mcp.open_program",
            start_of(&entry(&home), &approval_id),
        );
        assert!(
            ["ERR_APPROVAL_DRIFT", "ERR_SECRET_MISSING"].contains(&answer.as_str()),
            "{answer}"
        );
    }
    // The run asks for another command than the file has, before the yes and after it.
    write(&home, &entry(&home));
    let mut other = entry(&home);
    other["args"][0] = json!("--loud");
    assert_eq!(
        refused(&mut system, "trust.approval_create", wish("ask-3", &other)),
        "ERR_DENIED"
    );
    assert_eq!(
        refused(
            &mut system,
            "mcp.open_program",
            start_of(&other, &approval_id)
        ),
        "ERR_DENIED"
    );
    // One that would begin in another folder than its own is another start too.
    let mut elsewhere = wish("ask-4", &entry(&home));
    elsewhere["request"]["folder"] = json!(".");
    assert_eq!(
        refused(&mut system, "trust.approval_create", elsewhere),
        "ERR_DENIED"
    );
    // Nothing of this has used the yes.
    ok(
        &mut system,
        "mcp.open_program",
        start_of(&entry(&home), &approval_id),
    );
}

/// The question is cut when it is long, and the person reads the rest below it. A yes is for the rest too.
#[test]
fn a_variable_that_has_no_room_in_the_question_is_a_part_of_the_yes() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = world(&home, project.path());
    let mut long = entry(&home);
    for number in 0..9 {
        long["env"][format!("ONE_{number}")] = json!("x".repeat(60));
    }
    long["env"]["REGION"] = json!("Attica");
    write(&home, &long);
    let (approval_id, summary) = yes(&home, "ask-1", &long);
    assert!(!summary.contains("REGION"), "{summary}");
    let mut changed = long.clone();
    changed["env"]["REGION"] = json!("Crete");
    write(&home, &changed);
    let mut system = home.system();
    let start = start_of(&long, &approval_id);
    assert_eq!(
        refused(&mut system, "mcp.open_program", start.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    write(&home, &long);
    ok(&mut system, "mcp.open_program", start);
}

/// Such a program can ask a person for a finger or a password, so it is asked for a start that has its yes, and for no other one.
#[test]
fn a_program_that_prints_the_key_is_asked_only_for_a_start_with_its_yes() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = world(&home, project.path());
    let (manager, asks) = (home.marker("manager"), home.marker("asks"));
    let (first, second) = (&key()[..9], &key()[9..]);
    let lines = format!(
        "#!/bin/sh\necho x >> '{}'\nprintf '%s%s\\n' '{first}' '{second}'\n",
        asks.display()
    );
    fs::write(&manager, lines).unwrap();
    fs::set_permissions(&manager, fs::Permissions::from_mode(0o700)).unwrap();
    let manager = manager.canonicalize().unwrap();
    let count = || fs::read_to_string(&asks).unwrap().lines().count();
    ok(
        &mut home.owner(),
        "trust.secret_command",
        json!({"command_id": "cmd-1", "name": "tickets", "command": [manager.to_str().unwrap()]}),
    );
    assert_eq!(count(), 1);
    let (approval_id, _) = yes(&home, "ask-1", &entry(&home));
    // What the program has printed once is kept in memory, and a new kernel has nothing of it.
    kernel.stop();
    let _kernel = start_with_vault(&home, &[]);
    let mut system = home.system();
    let mut changed = entry(&home);
    changed["env"] = json!({"REGION": "Crete"});
    write(&home, &changed);
    let start = start_of(&entry(&home), &approval_id);
    assert_eq!(
        refused(&mut system, "mcp.open_program", start.clone()),
        "ERR_APPROVAL_DRIFT"
    );
    assert_eq!(count(), 1, "nobody was asked for a start that has no yes");
    write(&home, &entry(&home));
    ok(&mut system, "mcp.open_program", start);
    assert_eq!(count(), 2);
}

#[test]
fn a_file_that_does_not_count_and_a_key_that_is_not_stored_start_nothing() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = world(&home, project.path());
    let mut system = home.system();
    let inside = project.path().canonicalize().unwrap().join("server.sh");
    std::fs::write(&inside, "echo hello").unwrap();
    let own = "own";
    let cases = [
        // A name of a variable that the kernel sets, one that is none, and one that stands twice.
        (json!({"keys": {"PATH": "tickets"}}), "ERR_SETTINGS_INVALID"),
        (json!({"keys": {"A B": "tickets"}}), "ERR_SETTINGS_INVALID"),
        (
            json!({"keys": {"REGION": "tickets"}}),
            "ERR_SETTINGS_INVALID",
        ),
        // The key itself in the place of its name.
        (
            json!({"keys": {"TICKETS_KEY": key().to_uppercase()}}),
            "ERR_SETTINGS_INVALID",
        ),
        // More than a question can name.
        (
            json!({"keys": {"A".repeat(200): "tickets", "B": "tickets"}}),
            "ERR_SETTINGS_INVALID",
        ),
        (json!({"keys": {}}), "ERR_DENIED"),
        (json!({"enabled": false}), "ERR_DENIED"),
        // A model can write there, and then it would be the program that gets the key.
        (json!({"args": [inside.to_str().unwrap()]}), "ERR_DENIED"),
        (json!({"command": "./server.sh"}), "ERR_DENIED"),
        (json!({"command": "no-such-program-here"}), "ERR_DENIED"),
    ];
    for (change, code) in cases {
        let mut one = entry(&home);
        for (member, value) in change.as_object().unwrap() {
            one[member] = value.clone();
        }
        write(&home, &one);
        let answer = system.call("trust.approval_create", wish(own, &one));
        assert_eq!(
            answer["error"]["data"]["code"],
            json!(code),
            "{change}: {answer}"
        );
        assert!(
            !answer.to_string().contains(&key().to_uppercase()),
            "{answer}"
        );
    }
    let mut unknown = entry(&home);
    unknown["keys"] = json!({"TICKETS_KEY": "nobody"});
    write(&home, &unknown);
    let answer = system.call("trust.approval_create", wish("ask-9", &unknown));
    assert_eq!(
        answer["error"]["data"]["code"],
        json!("ERR_SECRET_MISSING"),
        "{answer}"
    );
}

/// A list of folders is one word, and so are the settings of a language. What a model can write there would run with the key in its environment.
#[test]
fn no_piece_of_a_word_or_of_a_variable_leads_into_a_project() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = world(&home, project.path());
    let mut system = home.system();
    let root = project.path().canonicalize().unwrap();
    let place = |rest: &str| root.join(rest).to_str().unwrap().to_owned();
    fs::create_dir(root.join("bin")).unwrap();
    // A model can turn a link that stands there, also in the middle of a way that ends somewhere else.
    std::os::unix::fs::symlink("/usr", root.join("link")).unwrap();
    let (bin, link) = (place("bin"), place("link/bin"));
    // The program starts in a folder of its own below the home. This way goes up from there, and from no other folder does it lead to the same place.
    let own = home
        .path()
        .canonicalize()
        .unwrap()
        .join("run/servers/tickets");
    let both = own.ancestors().find(|one| root.starts_with(one)).unwrap();
    let steps = own.strip_prefix(both).unwrap().components().count();
    let rest = root.strip_prefix(both).unwrap().display();
    let up = format!("{}{rest}/bin", "../".repeat(steps));
    // Found by its name in a good folder, and what stands there is a link into the project.
    let inside = root.join("tool");
    fs::copy(talker(&home), &inside).unwrap();
    let good = home.marker("good");
    fs::create_dir(&good).unwrap();
    std::os::unix::fs::symlink(&inside, good.join("linked")).unwrap();
    for change in [
        json!({"env": {"PATH": format!("{bin}:/usr/bin")}}),
        json!({"env": {"PATH": format!("/usr/bin:{bin}")}}),
        json!({"env": {"NODE_PATH": format!("/usr/lib:{bin}")}}),
        json!({"env": {"NODE_OPTIONS": format!("--no-warnings --require {bin}/x.js")}}),
        json!({"args": [format!("--x=/usr/lib:{bin}")]}),
        json!({"args": [format!("-I{bin}")]}),
        json!({"env": {"PYTHONPATH": link}}),
        // Nobody has made it yet, and a model can.
        json!({"env": {"PATH": format!("{}:/usr/bin", place("later/on/bin"))}}),
        json!({"args": [up]}),
        json!({"command": "linked", "env": {"PATH": good.to_str().unwrap()}}),
        json!({"env": {"PYTHONPATH": format!("/usr/lib:{up}")}}),
    ] {
        let mut one = entry(&home);
        for (member, value) in change.as_object().unwrap() {
            one[member] = value.clone();
        }
        write(&home, &one);
        let answer = system.call("trust.approval_create", wish("ask-1", &one));
        let said = &answer["error"]["data"];
        assert_eq!(said["code"], json!("ERR_DENIED"), "{change}: {answer}");
        assert!(
            answer.to_string().contains("folder of a project"),
            "{answer}"
        );
    }
    // An empty piece, and one without its beginning, are the folder in which a program works, and it can go to another one.
    for path in [
        "",
        ":/usr/bin",
        "/usr/bin:",
        "/usr/bin::/bin",
        "bin:/usr/bin",
        "./bin",
    ] {
        let mut one = entry(&home);
        one["env"] = json!({"PATH": path});
        write(&home, &one);
        let answer = system.call("trust.approval_create", wish("ask-1", &one));
        let said = &answer["error"]["data"];
        assert_eq!(
            said["code"],
            json!("ERR_SETTINGS_INVALID"),
            "{path:?}: {answer}"
        );
    }
    // Lists of other places, and words that only look like a place, are no reason to refuse.
    let mut fine = entry(&home);
    fine["args"] = json!([
        "--x=/usr/lib:/opt",
        "https://example.com/a",
        "@me/tool@1.0.0",
        "-y"
    ]);
    fine["env"] = json!({"PATH": "/usr/bin:/bin", "NODE_OPTIONS": "--no-warnings"});
    write(&home, &fine);
    yes(&home, "ask-2", &fine);
}

#[test]
fn a_program_and_what_it_has_started_end_with_the_file_the_run_and_the_kernel() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let mut kernel = world(&home, project.path());
    // The owner takes the server away while it works.
    let (mut system, server) = started(&home, "ask-1");
    let child = asked(&mut system, &server, "child");
    assert!(is_there(&child));
    home.config("mcp.json", "{\"mcpServers\": {}}");
    let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 10});
    assert_eq!(
        refused(&mut system, "codeidx.talk_server", wish),
        "ERR_DENIED"
    );
    assert!(is_gone_soon(&child));
    // It ends by itself, and leaves somebody behind.
    write(&home, &entry(&home));
    let (mut system, server) = started(&home, "ask-2");
    let child = asked(&mut system, &server, "child");
    say(&mut system, &server, "leave\n");
    let (_, last) = listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert!(last["why"].is_string(), "{last}");
    assert!(is_gone_soon(&child));
    // Its input is closed.
    let (mut system, server) = started(&home, "ask-3");
    let stop = json!({"run_id": RUN, "server_id": server, "stop": true});
    ok(&mut system, "codeidx.talk_server", stop);
    let (said, _) = listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert_eq!(said, "bye\n");
    // It goes on after its input was closed, and is ended.
    let (mut system, server) = started(&home, "ask-6");
    let child = asked(&mut system, &server, "child");
    assert_eq!(asked(&mut system, &server, "deaf"), "");
    let stop = json!({"run_id": RUN, "server_id": server, "stop": true});
    let closed = Instant::now();
    ok(&mut system, "codeidx.talk_server", stop.clone());
    let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 300});
    let answer = ok(&mut system, "codeidx.talk_server", wish);
    assert_eq!(answer["has_ended"], json!(false), "{answer}");
    ok(&mut system, "codeidx.talk_server", stop);
    listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert!(!is_there(&child), "the end is told when it is certain");
    let took = closed.elapsed();
    assert!(
        took < Duration::from_secs(5),
        "nobody waits for its time: {took:?}"
    );
    // Somebody stops the run.
    let (mut system, server) = started(&home, "ask-4");
    let child = asked(&mut system, &server, "child");
    assert_eq!(killed(&mut system, "stop-1"), json!(1));
    listen(&mut system, &server, |_, answer| {
        answer["has_ended"] == json!(true)
    });
    assert!(!is_there(&child), "the end is told when it is certain");
    let heard = home.path().join("run/servers/tickets/heard");
    assert!(heard.exists(), "it is told to end before it is killed");
    // The kernel is killed, and nobody of it can do anything any more.
    let (mut system, server) = started(&home, "ask-5");
    let child = asked(&mut system, &server, "child");
    // It does not notice that nobody talks with it any more.
    assert_eq!(asked(&mut system, &server, "deaf"), "");
    kernel.child.kill().unwrap();
    assert!(is_gone_soon(&child));
}
