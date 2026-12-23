//! The disposable copy of a project, and the relays of the Linux sandbox. Both work the same on every system.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_trust::Code;
use harness_trust::sandbox::{Overlay, bridge};
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn project() -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap().join("έργο");
    for name in ["src/βάθος", ".git", "sealed"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    for name in [
        "src/a.txt",
        "src/βάθος/β.txt",
        ".git/config",
        "sealed/answer",
        ".env",
        "run.sh",
    ] {
        fs::write(root.join(name), "πρωτότυπο").unwrap();
    }
    fs::set_permissions(root.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    symlink("src/a.txt", root.join("near")).unwrap();
    symlink("../src/../run.sh", root.join("src/up")).unwrap();
    symlink("../../outside", root.join("far")).unwrap();
    symlink("/etc/hosts", root.join("absolute")).unwrap();
    fs::write(folder.path().join("outside"), "x").unwrap();
    (folder, root)
}

#[test]
fn a_copy_has_the_project_and_nothing_private() {
    let (_folder, root) = project();
    let unreadable = [("**/.env".to_owned(), Vec::new())];
    let overlay = Overlay::new(&root, &[root.join("sealed")], &unreadable).unwrap();
    let copy = overlay.root().to_path_buf();
    for name in ["src/a.txt", "src/βάθος/β.txt", "run.sh", "near", "src/up"] {
        assert_eq!(
            fs::read_to_string(copy.join(name)).unwrap(),
            "πρωτότυπο",
            "{name}"
        );
    }
    assert_eq!(
        fs::metadata(copy.join("run.sh"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    let left_out: Vec<&str> = overlay
        .left_out()
        .iter()
        .map(|path| path.to_str().unwrap())
        .collect();
    assert_eq!(left_out, [".env", ".git", "absolute", "far", "sealed"]);
    // A change of the copy is no change of the project, and nothing of the copy stays.
    fs::write(copy.join("src/a.txt"), "άλλο").unwrap();
    fs::remove_file(copy.join("run.sh")).unwrap();
    assert_eq!(
        fs::read_to_string(root.join("src/a.txt")).unwrap(),
        "πρωτότυπο"
    );
    assert!(root.join("run.sh").exists());
    fs::set_permissions(copy.join("src"), fs::Permissions::from_mode(0o000)).unwrap();
    drop(overlay);
    assert!(!copy.exists());
}

#[test]
fn a_home_is_no_project_to_copy() {
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    for path in [
        home.as_path(),
        Path::new("/"),
        Path::new("/no/such/place"),
        Path::new("relative"),
    ] {
        assert_eq!(
            Overlay::new(path, &[], &[]).unwrap_err().code(),
            Code::SandboxSpec
        );
    }
}

/// The relay with its command, in a process group of its own, so that the test can stop all of it.
struct Group(Child);

impl Drop for Group {
    fn drop(&mut self) {
        let group = nix::unistd::Pid::from_raw(self.0.id().cast_signed());
        // intentionally ignored: the group may have ended by itself.
        let _ = nix::sys::signal::killpg(group, nix::sys::signal::Signal::SIGKILL);
        // intentionally ignored: the same.
        let _ = self.0.wait();
    }
}

/// A stand-in for the recording proxy: answers with what it got, turned around.
fn proxy() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut text = String::new();
            stream.read_to_string(&mut text).unwrap();
            stream
                .write_all(text.chars().rev().collect::<String>().as_bytes())
                .unwrap();
        }
    });
    port
}

fn talk(port: u16, text: &str) -> std::io::Result<String> {
    let mut stream = TcpStream::connect(("127.0.0.1", port))?;
    stream.set_read_timeout(Some(Duration::from_secs(20)))?;
    stream.write_all(text.as_bytes())?;
    stream.shutdown(Shutdown::Write)?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer)?;
    Ok(answer)
}

#[test]
fn the_relays_join_the_port_inside_to_the_proxy_outside() {
    let folder = tempfile::tempdir().unwrap();
    let outside = bridge::Outside::start(&folder.path().join("proxy"), proxy()).unwrap();
    // On this machine both sides share one loopback address, so the port inside is another one.
    let inside = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let program = Path::new(env!("CARGO_BIN_EXE_harness-sandbox-bridge"));
    let argv = ["/bin/sh", "-c", "echo έτοιμο; exec cat"].map(str::to_owned);
    let words = bridge::command(program, folder.path(), inside, &argv);
    let mut child = Command::new(&words[0])
        .args(&words[1..])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .process_group(0)
        .spawn()
        .unwrap();
    let mut line = [0; "έτοιμο\n".len()];
    child
        .stdout
        .as_mut()
        .unwrap()
        .read_exact(&mut line)
        .unwrap();
    let _group = Group(child);
    // The command began only after the relay listened, so the first try works.
    assert_eq!(talk(inside, "Καλημέρα").unwrap(), "αρέμηλαΚ");
    let long = "αβγ".repeat(100_000);
    let expected: String = long.chars().rev().collect();
    let many: Vec<_> = (0..8)
        .map(|_| {
            let long = long.clone();
            std::thread::spawn(move || talk(inside, &long).unwrap())
        })
        .collect();
    for one in many {
        assert_eq!(one.join().unwrap(), expected);
    }
    // Without the relay outside the way ends.
    drop(outside);
    let start = Instant::now();
    while talk(inside, "x").is_ok_and(|answer| answer == "x") {
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_command_does_not_begin_without_its_relay() {
    let folder = tempfile::tempdir().unwrap();
    let taken = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    let program = Path::new(env!("CARGO_BIN_EXE_harness-sandbox-bridge"));
    let trace = folder.path().join("started");
    let words = bridge::command(
        program,
        folder.path(),
        port,
        &[
            "/usr/bin/touch".to_owned(),
            trace.to_str().unwrap().to_owned(),
        ],
    );
    let done = Command::new(&words[0]).args(&words[1..]).output().unwrap();
    assert_eq!(done.status.code(), Some(126));
    assert!(!trace.exists());
}
