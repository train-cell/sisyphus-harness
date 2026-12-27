//! Which places the owner can store, and what a command for one may look like. The cases stand in `evals/contracts/places`, and the organs
//! of the backends read the same ones where they decide the same thing.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_protocol::contracts_generated::place_generated::Place;
use harness_trust::place::key::Key;
use harness_trust::place::remote::{self, Remote};
use harness_trust::place::{self, Refusal};
use harness_trust::sandbox::Limits;
use harness_trust::sandbox::container::{self, Container, Mount};
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};

fn table(name: &str) -> Value {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../evals/contracts/places");
    serde_json::from_str(&fs::read_to_string(folder.join(name)).unwrap()).unwrap()
}

/// The place of a case: the one below `base`, with the members that the case changes.
fn place_of(table: &Value, case: &Value) -> Value {
    let mut place = table["base"][case["of"].as_str().unwrap()].clone();
    for (name, value) in case["change"].as_object().unwrap() {
        place[name] = value.clone();
    }
    place
}

#[test]
fn only_a_place_that_holds_can_be_stored() {
    let table = table("stored.json");
    let cases = table["cases"].as_array().unwrap();
    assert!(cases.len() >= 50, "{}", cases.len());
    for case in cases {
        let answer = place::parse(&place_of(&table, case));
        let code = answer.as_ref().err().map(Refusal::code);
        assert_eq!(code, case["refused"].as_str(), "{}", case["name"]);
    }
}

#[test]
fn two_places_never_have_one_name() {
    let table = table("stored.json");
    let [container, remote] = ["container", "remote"].map(|kind| table["base"][kind].clone());
    let mut twin = remote.clone();
    twin["name"] = container["name"].clone();
    let list = place::parse_list(&json!({"places": [container.clone(), remote]})).unwrap();
    assert_eq!(list.places.len(), 2);
    let refused = place::parse_list(&json!({"places": [container, twin]})).unwrap_err();
    assert_eq!(refused.code(), "ERR_SAME_NAME");
}

#[test]
fn a_command_for_a_place_is_a_program_with_its_words() {
    let long = "α".repeat(3000);
    let many = vec!["x"; 33];
    let much = vec!["y".repeat(4000); 5];
    let cases: Vec<(&str, Value, Option<&str>)> = vec![
        ("a program", json!(["pytest", "-q", "δοκιμές"]), None),
        (
            "words over two lines",
            json!(["python3", "-c", "a = 1\nprint(a)\n"]),
            None,
        ),
        ("a family", json!(["echo", "👩\u{200d}👧 καλημέρα"]), None),
        ("nothing", json!([]), Some("ERR_COMMAND")),
        ("an empty program", json!(["", "x"]), Some("ERR_COMMAND")),
        (
            "a program that is an option",
            json!(["--privileged"]),
            Some("ERR_COMMAND"),
        ),
        (
            "a program that is a variable",
            json!(["LD_PRELOAD=x", "true"]),
            Some("ERR_COMMAND"),
        ),
        (
            "a word that is too long",
            json!(["echo", long]),
            Some("ERR_COMMAND"),
        ),
        ("too many words", json!(many), Some("ERR_COMMAND")),
        ("too much in all", json!(much), Some("ERR_COMMAND")),
        (
            "a zero byte",
            json!(["echo", "a\u{0}b"]),
            Some("ERR_CONTROL"),
        ),
        (
            "a sign for a terminal",
            json!(["echo", "a\u{1b}[2Jb"]),
            Some("ERR_CONTROL"),
        ),
        (
            "a sign that nobody sees",
            json!(["echo", "a\u{200b}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
        (
            "text that turns around",
            json!(["echo", "a\u{202e}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
        (
            "a joint between letters",
            json!(["echo", "a\u{200d}b"]),
            Some("ERR_HIDDEN_CHARACTER"),
        ),
    ];
    for (name, argv, refused) in cases {
        let argv: Vec<String> = serde_json::from_value(argv).unwrap();
        let answer = place::check_argv(&argv);
        assert_eq!(answer.err().as_ref().map(Refusal::code), refused, "{name}");
    }
}

#[test]
fn a_command_starts_in_the_folder_of_its_place_or_below_it() {
    for good in [".", "src", "src/μονάδες", "a,b=c", "...three"] {
        assert_eq!(place::check_folder(good), Ok(()), "{good}");
    }
    for bad in [
        "", "..", "src/..", "../x", "/etc", "src//x", "src/", "./src", "~", "~/x", "a\nb",
        "a\u{0}b",
    ] {
        let refused = place::check_folder(bad).unwrap_err();
        assert_eq!(refused.code(), "ERR_FOLDER", "{bad:?}");
    }
}

/// The input of a case: `base` with what the case changes. Of an object only the named members change.
fn input(table: &Value, case: &Value) -> Value {
    let mut all = table["base"].clone();
    for (name, value) in case["change"].as_object().unwrap() {
        match value.as_object() {
            Some(members) => {
                for (member, value) in members {
                    all[name][member] = value.clone();
                }
            }
            None => all[name] = value.clone(),
        }
    }
    all
}

fn same_as_the_table(name: &str, answer: impl Fn(&Value) -> Result<Vec<String>, Refusal>) {
    let table = table(name);
    for case in table["cases"].as_array().unwrap() {
        let answer = answer(&input(&table, case));
        match case["refused"].as_str() {
            Some(code) => assert_eq!(answer.unwrap_err().code(), code, "{}", case["name"]),
            None => assert_eq!(json!(answer.unwrap()), case["words"], "{}", case["name"]),
        }
    }
}

fn read<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn the_words_of_a_container_are_those_of_the_table() {
    same_as_the_table("container.json", |all| {
        let Place::Container(place) = place::parse(&all["place"]).unwrap() else {
            panic!("{all}");
        };
        container::words(&Container {
            place: &place,
            argv: &read::<Vec<String>>(&all["argv"]),
            folder: all["folder"].as_str().unwrap(),
            name: all["name"].as_str().unwrap(),
            home: all["home"].as_str().unwrap(),
            user: all["user"].as_str().unwrap(),
            project: Path::new(all["project"].as_str().unwrap()),
            mounts: &read::<Vec<Mount>>(&all["mounts"]),
            limits: &Limits::default(),
        })
    });
}

#[test]
fn the_words_of_ssh_are_those_of_the_table() {
    same_as_the_table("remote.json", |all| {
        let Place::Remote(place) = place::parse(&all["place"]).unwrap() else {
            panic!("{all}");
        };
        remote::words(&Remote {
            place: &place,
            argv: &read::<Vec<String>>(&all["argv"]),
            folder: all["folder"].as_str().unwrap(),
            seconds: all["seconds"].as_u64().unwrap(),
            sign: all["sign"].as_str().unwrap(),
            values: &read(&all["values"]),
            way: &read::<Vec<String>>(&all["way"]),
        })
    });
}

/// `ssh` is told to look for the name of the place (`HostKeyAlias`), so the key counts for that one name and for no other computer.
#[test]
fn the_file_of_known_computers_has_one_name_with_one_key() {
    let entry = table("remote.json")["base"]["place"].clone();
    let Place::Remote(place) = place::parse(&entry).unwrap() else {
        panic!("{entry}");
    };
    let (name, key) = (&entry["name"], &entry["host_key"]);
    let line = format!("{} {}\n", name.as_str().unwrap(), key.as_str().unwrap());
    assert_eq!(remote::known_host(&place), line);
}

/// The program of the system that reads such keys has the last word. It gets files of this test only, and never asks anything.
fn public_half(folder: &Path, text: &str) -> String {
    let file = folder.join("key");
    fs::write(&file, text).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
    let done = Command::new("/usr/bin/ssh-keygen")
        .args(["-y", "-P", "", "-f"])
        .arg(&file)
        .env_clear()
        .env("HOME", folder)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
    String::from_utf8(done.stdout).unwrap().trim().to_owned()
}

fn made_by_ssh_keygen(folder: &Path, words: &[&str]) -> String {
    let file = folder.join(format!("made-{}", words.join("")));
    let done = Command::new("/usr/bin/ssh-keygen")
        .args(["-q", "-C", "", "-f"])
        .arg(&file)
        .args(words)
        .env_clear()
        .env("HOME", folder)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
    fs::read_to_string(file).unwrap()
}

#[test]
fn a_new_key_is_one_that_ssh_reads() {
    let folder = tempfile::tempdir().unwrap();
    let (one, other) = (Key::new().unwrap(), Key::new().unwrap());
    assert_eq!(public_half(folder.path(), one.text()), one.public());
    assert!(one.public().starts_with("ssh-ed25519 AAAA"));
    assert_ne!(one.public(), other.public());
}

#[test]
fn a_key_of_the_owner_is_taken_when_a_program_can_use_it() {
    let folder = tempfile::tempdir().unwrap();
    let folder = folder.path();
    for words in [["-t", "ed25519", "-N", ""], ["-t", "ecdsa", "-N", ""]] {
        let text = made_by_ssh_keygen(folder, &words);
        let key = Key::parse(&text.replace('\n', "\r\n")).unwrap();
        assert_eq!(public_half(folder, key.text()), key.public());
    }
    let locked = made_by_ssh_keygen(folder, &["-t", "ed25519", "-N", "a phrase"]);
    let whole = made_by_ssh_keygen(folder, &["-t", "ed25519", "-N", "", "-Z", "aes256-ctr"]);
    let cut = format!("{}\n{}", &whole[..120], "-----END OPENSSH PRIVATE KEY-----");
    let cases = [
        (locked.as_str(), "passphrase"),
        (cut.as_str(), "damaged"),
        ("ssh-ed25519 AAAA", "OPENSSH PRIVATE KEY"),
        (&"x".repeat(40_000), "too long"),
    ];
    for (text, why) in cases {
        let refused = Key::parse(text).err().unwrap();
        assert_eq!(refused.code(), "ERR_KEY");
        assert!(refused.to_string().contains(why), "{refused}");
    }
}

/// The shell of the user there reads the last word of `ssh` first, and it can be any one. So each one of this computer gets it here, and what
/// begins in the end is the same command with the same words.
#[test]
fn every_shell_of_a_user_there_begins_the_same_command() {
    let folder = tempfile::tempdir().unwrap();
    let there = folder.path().canonicalize().unwrap();
    fs::create_dir(there.join("a'b $c!")).unwrap();
    let table = table("remote.json");
    let mut entry = table["base"]["place"].clone();
    entry["folder"] = json!(there);
    let Place::Remote(place) = place::parse(&entry).unwrap() else {
        panic!("{entry}");
    };
    let text = r#"pwd; printf '%s|' "$@"; exit 7"#;
    let argv = [
        "/bin/sh",
        "-c",
        text,
        "sh",
        "a'b\"c\\",
        "$HOME `id` !! ~ *",
        "δύο\nγραμμές",
        "",
        "%d {a,b}",
    ];
    let sign = "0123456789abcdef0123456789abcdef";
    let words = remote::words(&Remote {
        place: &place,
        argv: &argv.map(str::to_owned),
        folder: "a'b $c!",
        seconds: 60,
        sign,
        values: &std::collections::BTreeMap::new(),
        way: &["/nowhere".to_owned()],
    })
    .unwrap();
    let mut tried = Vec::new();
    for shell in ["sh", "bash", "zsh", "dash", "ksh", "csh", "tcsh", "fish"] {
        let places = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
        let mut places = places
            .map(|folder| Path::new(folder).join(shell))
            .into_iter();
        let Some(program) = places.find(|program| program.is_file()) else {
            continue;
        };
        tried.push(shell);
        let mut child = Command::new(program)
            .args(["-c", words.last().unwrap()])
            .env_clear()
            // An empty home: no settings of the person.
            .env("HOME", &there)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = child.stdin.take().unwrap();
        line.write_all(b"theword\n").unwrap();
        let mut said = [String::new(), String::new()];
        child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut said[0])
            .unwrap();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut said[1])
            .unwrap();
        // The end of the line is the word to end everything, so it stays open until here.
        drop(line);
        assert_eq!(child.wait().unwrap().code(), Some(7), "{shell}: {said:?}");
        let here = there.join("a'b $c!");
        let here = here.display();
        let out = format!("{here}\na'b\"c\\|$HOME `id` !! ~ *|δύο\nγραμμές||%d {{a,b}}|");
        assert_eq!(said[0], out, "{shell}");
        assert_eq!(
            said[1],
            format!("{sign} begin\n\ntheword end 7\n"),
            "{shell}"
        );
    }
    assert!(tried.contains(&"sh"), "{tried:?}");
}

const SIGN: &str = "0123456789abcdef0123456789abcdef";

/// What the shell there reads for a command of one second that starts in this folder.
fn text_for(folder: &Path, argv: [&str; 2]) -> String {
    let mut entry = table("remote.json")["base"]["place"].clone();
    entry["folder"] = json!(folder.canonicalize().unwrap());
    let Place::Remote(place) = place::parse(&entry).unwrap() else {
        panic!("{entry}");
    };
    let words = remote::words(&Remote {
        place: &place,
        argv: &argv.map(str::to_owned),
        folder: ".",
        seconds: 1,
        sign: SIGN,
        values: &std::collections::BTreeMap::new(),
        way: &["/nowhere".to_owned()],
    });
    words.unwrap().pop().unwrap()
}

/// The line can break after the other side has said that it is ready and before our word is there, or in the middle of the word. The kernel
/// may say then that nothing has begun, so nothing does.
#[test]
fn a_command_there_does_not_begin_without_our_whole_word() {
    let folder = tempfile::tempdir().unwrap();
    let text = text_for(folder.path(), ["/usr/bin/touch", "began"]);
    for said in ["", "thewo"] {
        let mut child = Command::new("/bin/sh")
            .args(["-c", &text])
            .env_clear()
            .env("HOME", folder.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = child.stdin.take().unwrap();
        line.write_all(said.as_bytes()).unwrap();
        drop(line);
        let done = child.wait_with_output().unwrap();
        assert_eq!(done.status.code(), Some(96), "{said}");
        assert_eq!(done.stderr, format!("{SIGN} begin\n").as_bytes(), "{said}");
        assert!(!folder.path().join("began").exists(), "{said}");
    }
}

/// A line can be lost without a word: then nobody there hears its end. So the other side has a clock of its own, which rings half a minute after
/// the time of the command. The test does not wait that long.
#[test]
fn a_command_on_a_line_that_was_lost_ends_by_the_clock_there() {
    let folder = tempfile::tempdir().unwrap();
    let text = text_for(folder.path(), ["sleep", "60"]);
    // The quotes are numbers in it.
    let soon = text.replacen(r"\004731\0047", r"\00471\0047", 1);
    assert_ne!(soon, text);
    let mut child = Command::new("/bin/sh")
        .args(["-c", &soon])
        .env_clear()
        .env("HOME", folder.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut line = child.stdin.take().unwrap();
    line.write_all(b"theword\n").unwrap();
    let status = child.wait().unwrap();
    // The line was open until here. The code is the one of the signal with which the clock asks.
    drop(line);
    assert_eq!(status.code(), Some(128 + 15));
}
