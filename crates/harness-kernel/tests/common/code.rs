//! A small project with code, and the words with which a test talks to a language server through the kernel.

use super::machine::{ok, project};
use super::sandbox::RUN;
use super::{Client, Home};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PATIENCE: Duration = Duration::from_secs(120);

pub fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A small project in Python with a caller, a caller of the caller, and tests.
pub fn code_project(home: &Home) -> PathBuf {
    let root = project(home);
    write(&root, "src/__init__.py", "");
    write(
        &root,
        "src/vault.py",
        "def remember(text):\n    return text\n\n\ndef forget(text):\n    return None\n",
    );
    write(
        &root,
        "src/desk.py",
        "from src.vault import remember\n\n\ndef note(text):\n    return remember(text)\n",
    );
    write(
        &root,
        "src/shop.py",
        "from src.desk import note\n\n\ndef open_shop():\n    note('Καλημέρα')\n",
    );
    write(
        &root,
        "tests/test_vault.py",
        "from src.vault import remember\n\n\ndef test_remember():\n    assert remember('ναι') == 'ναι'\n",
    );
    root
}

pub fn lines(client: &mut Client, path: &str) -> Value {
    ok(
        client,
        "codeidx.read",
        json!({"run_id": RUN, "path": path, "from": 1, "count": 200}),
    )
}

pub fn hex(text: &str) -> String {
    text.bytes().map(|byte| format!("{byte:02x}")).collect()
}

pub fn open(client: &mut Client, run: &str, language: &str) -> Value {
    ok(
        client,
        "codeidx.open_server",
        json!({"run_id": run, "language": language}),
    )["server_id"]
        .clone()
}

/// Everything that a server says until `is_enough`, and the last answer.
pub fn listen(
    client: &mut Client,
    server: &Value,
    is_enough: impl Fn(&str, &Value) -> bool,
) -> (String, Value) {
    let begin = Instant::now();
    let mut bytes = Vec::new();
    loop {
        let wish = json!({"run_id": RUN, "server_id": server, "wait_ms": 500});
        let answer = ok(client, "codeidx.talk_server", wish);
        let hex = answer["data_hex"].as_str().unwrap();
        bytes.extend(
            (0..hex.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap()),
        );
        let text = String::from_utf8(bytes.clone()).unwrap();
        if is_enough(&text, &answer) {
            return (text, answer);
        }
        assert!(
            begin.elapsed() < PATIENCE,
            "only this came: {text:?} {answer}"
        );
    }
}

pub fn say(client: &mut Client, server: &Value, text: &str) {
    let wish = json!({"run_id": RUN, "server_id": server, "send_hex": hex(text)});
    let answer = ok(client, "codeidx.talk_server", wish);
    assert_eq!(answer["has_ended"], json!(false), "{answer}");
}
