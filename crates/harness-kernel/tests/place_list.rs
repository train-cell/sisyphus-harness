//! The places of the owner for commands beside the sandbox (D71): who writes them, what is refused, and that nobody sees a key. Which places
//! hold at all is said by the table that `crates/harness-trust/tests/places.rs` reads.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::in_process::{World, call, code};
use common::mode_of;
use harness_trust::place::key::Key;
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

fn container(name: &str) -> Value {
    json!({
        "kind": "container", "name": name, "image": format!("example/python@sha256:{}", "0a".repeat(32)),
        "access": "read", "memory_mb": 512, "cpus": 0.5, "pids": 64, "minutes": 5,
    })
}

fn remote(name: &str) -> Value {
    json!({
        "kind": "remote", "name": name, "host": "build.example.com", "port": 22, "user": "builder",
        "folder": "/srv/έργο", "host_key": format!("ssh-ed25519 {}", "AAAAC3NzaC1lZDI1NTE5AAAA".to_owned() + &"A".repeat(44)),
        "minutes": 5, "env": [],
    })
}

fn file(world: &World, name: &str) -> PathBuf {
    world.app.home.root().join(name)
}

fn names(world: &World) -> Vec<String> {
    let list = call(
        &mut world.session("system.token"),
        "trust.place_list",
        json!({}),
    );
    let places = list["places"].as_array().unwrap().iter();
    places
        .map(|stored| stored["place"]["name"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn the_owner_adds_lists_and_removes_places() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    assert_eq!(names(&world), Vec::<String>::new());
    let first = call(
        &mut owner,
        "trust.place_add",
        json!({"place": container("tests")}),
    );
    assert_eq!(
        first,
        json!({"place": container("tests"), "public_key": null})
    );
    let second = call(
        &mut owner,
        "trust.place_add",
        json!({"place": remote("builder")}),
    );
    assert_eq!(second["place"], remote("builder"));
    let public = second["public_key"].as_str().unwrap();
    assert!(public.starts_with("ssh-ed25519 AAAA"), "{public}");
    let list = call(&mut owner, "trust.place_list", json!({}));
    assert_eq!(list, json!({"places": [first, second]}));
    let gone = call(&mut owner, "trust.place_remove", json!({"name": "builder"}));
    assert_eq!(gone, json!({"name": "builder"}));
    assert_eq!(names(&world), ["tests"]);
    assert!(!file(&world, "secrets/places/builder").exists());
    let again = code(&mut owner, "trust.place_remove", json!({"name": "builder"}));
    assert_eq!(again, "ERR_NOT_FOUND");
}

/// The files count only while nobody else can have written them, and the key is for its owner alone.
#[test]
fn the_files_are_private() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    call(
        &mut owner,
        "trust.place_add",
        json!({"place": remote("builder")}),
    );
    assert_eq!(mode_of(&file(&world, "secrets/places")), 0o700);
    assert_eq!(mode_of(&file(&world, "secrets/places/builder")), 0o600);
    assert_eq!(mode_of(&file(&world, "config/places.json")), 0o600);
}

#[test]
fn nobody_but_the_owner_writes_places() {
    let world = World::new();
    call(
        &mut world.session("owner.token"),
        "trust.place_add",
        json!({"place": container("tests")}),
    );
    for mut session in [world.session("system.token"), world.worker()] {
        for (method, params) in [
            ("trust.place_add", json!({"place": container("other")})),
            ("trust.place_remove", json!({"name": "tests"})),
        ] {
            assert_eq!(code(&mut session, method, params), "ERR_DENIED", "{method}");
        }
    }
    assert_eq!(
        code(&mut world.worker(), "trust.place_list", json!({})),
        "ERR_DENIED"
    );
    assert_eq!(names(&world), ["tests"]);
}

#[test]
fn a_place_that_does_not_hold_changes_nothing() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    call(
        &mut owner,
        "trust.place_add",
        json!({"place": container("tests")}),
    );
    let mut by_tag = container("other");
    by_tag["image"] = json!("example/python:latest");
    let mut as_root = remote("other");
    as_root["user"] = json!("root");
    let key = Key::new().unwrap();
    for params in [
        json!({"place": by_tag}),
        json!({"place": as_root}),
        // The name is there already.
        json!({"place": remote("tests")}),
        json!({"place": container("other"), "key": key.text()}),
        json!({"place": remote("other"), "key": "no key"}),
        json!({"place": container("other"), "more": 1}),
        json!({}),
    ] {
        code(&mut owner, "trust.place_add", params);
        assert_eq!(names(&world), ["tests"]);
    }
    assert!(!file(&world, "secrets/places").exists());
}

/// Whoever wants to change a place reads what to do.
#[test]
fn a_second_place_with_one_name_says_what_to_do() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    let ask = json!({"jsonrpc": "2.0", "id": "req-1", "method": "trust.place_add", "params": {"place": remote("builder")}});
    let mut add = || owner.handle(ask.to_string().as_bytes()).message;
    assert!(add().get("result").is_some());
    let key = fs::read(file(&world, "secrets/places/builder")).unwrap();
    let refused = add()["error"].to_string();
    assert!(refused.contains("remove it first"), "{refused}");
    // The other computer lets in the first key, so that one stays.
    assert_eq!(
        fs::read(file(&world, "secrets/places/builder")).unwrap(),
        key
    );
}

/// The entry goes into every question and into the record, so a secret in it would be read by many.
#[test]
fn an_entry_with_a_stored_secret_is_refused() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    let value = format!("sk-example-{}", "q8".repeat(12));
    let secret = json!({"name": "a.key", "value": value});
    call(&mut owner, "trust.secret_set", secret);
    let mut entry = remote("builder");
    entry["folder"] = json!(format!("/srv/{value}"));
    code(&mut owner, "trust.place_add", json!({"place": entry}));
    assert_eq!(names(&world), Vec::<String>::new());
    assert!(!file(&world, "secrets/places/builder").exists());
}

/// The disk is full, or the folder cannot be written. A key that belongs to no place would lie there for good.
#[test]
fn a_place_that_cannot_be_written_leaves_no_key() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    let new = json!({"place": remote("builder")});
    let config = file(&world, "config");
    fs::create_dir_all(&config).unwrap();
    let mode = |mode| fs::set_permissions(&config, fs::Permissions::from_mode(mode)).unwrap();
    mode(0o500);
    let refused = code(&mut owner, "trust.place_add", new.clone());
    mode(0o700);
    assert_eq!(refused, "ERR_INTERNAL");
    assert!(!file(&world, "secrets/places/builder").exists());
    assert_eq!(names(&world), Vec::<String>::new());
    call(&mut owner, "trust.place_add", new);
}

/// The owner can bring a key. The answer has its public half, and no file but the one for `ssh` has the rest.
#[test]
fn a_key_is_never_shown() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    let key = Key::new().unwrap();
    let params = json!({"place": remote("builder"), "key": key.text()});
    let answer = call(&mut owner, "trust.place_add", params);
    assert_eq!(answer["public_key"], key.public());
    let own = file(&world, "secrets/places/builder");
    assert_eq!(fs::read_to_string(&own).unwrap(), key.text());
    let secret: String = key.text().lines().nth(3).unwrap().to_owned();
    let mut folders = vec![world.app.home.root().to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else if path != own && path.metadata().unwrap().is_file() {
                let bytes = fs::read(&path).unwrap();
                let has = bytes
                    .windows(secret.len())
                    .any(|part| part == secret.as_bytes());
                assert!(!has, "{}", path.display());
            }
        }
    }
    assert!(!answer.to_string().contains(&secret));
}

/// A file that somebody else could have written, or that says something unknown, opens no place at all.
#[test]
fn a_damaged_list_opens_nothing() {
    let world = World::new();
    let mut owner = world.session("owner.token");
    call(
        &mut owner,
        "trust.place_add",
        json!({"place": container("tests")}),
    );
    let list = file(&world, "config/places.json");
    let good = fs::read_to_string(&list).unwrap();
    for text in [
        good.replace("\"minutes\"", "\"hours\""),
        good.replace("sha256:0a", "sha256:zz"),
        "[]".to_owned(),
        "{".to_owned(),
    ] {
        fs::write(&list, text).unwrap();
        let params = json!({"place": container("other")});
        assert_eq!(
            code(&mut owner, "trust.place_list", json!({})),
            "ERR_SETTINGS_INVALID"
        );
        assert_eq!(
            code(&mut owner, "trust.place_add", params),
            "ERR_SETTINGS_INVALID"
        );
    }
    fs::write(&list, &good).unwrap();
    assert_eq!(names(&world), ["tests"]);
}
