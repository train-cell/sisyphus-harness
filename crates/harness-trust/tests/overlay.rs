//! The disposable copy of a project, and the relays of the Linux sandbox. Both work the same on every system.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use harness_trust::Code;
use harness_trust::sandbox::{Overlay, bridge};
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::UnixStream;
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

/// Whoever worked in the copy can have made folders in each other without an end.
#[test]
fn a_copy_goes_however_deep_a_command_has_made_it() {
    let (_folder, root) = project();
    let overlay = Overlay::new(&root, &[], &[]).unwrap();
    let copy = overlay.root().to_path_buf();
    common::deep(&copy, 20_000);
    drop(overlay);
    assert!(!copy.exists() && !copy.parent().unwrap().exists());
}

#[test]
fn a_copy_has_the_project_and_nothing_private() {
    let (_folder, root) = project();
    let unreadable = [("**/.env".to_owned(), Vec::new())];
    let overlay = Overlay::new(&root, &[root.join("sealed")], &unreadable).unwrap();
    let copy = overlay.root().to_path_buf();
    // Where the folder for temporary files is shared, nobody else may look at the project.
    let above = fs::metadata(copy.parent().unwrap()).unwrap().permissions();
    assert_eq!(above.mode() & 0o777, 0o700);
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

/// A link that goes through another link moves differently than its words say.
#[test]
fn no_link_leads_out_of_a_copy() {
    let (folder, root) = project();
    fs::create_dir_all(root.join("d/e")).unwrap();
    let kept = [
        ("d/up", ".."),
        ("d/e/top", "../up"),
        ("d/through", "up/src/a.txt"),
        ("d/missing", "../not/there"),
        ("d/open", "e/top/not/../src/a.txt"),
    ];
    let away = [
        ("d/above", "up/.."),
        ("d/leak", "up/../outside"),
        (
            "d/far",
            "up/../../../../../../../../../../../../../../etc/hosts",
        ),
        // Its words say that it ends deep inside.
        ("d/zig", "up/../a/b/c/d/../../../../.."),
        // It leaves the copy and comes back.
        ("d/around", "up/../project/src/a.txt"),
        ("d/deeper", "e/top/../outside"),
        ("d/open-too", "e/top/not/../../src/a.txt"),
        // Links to links that lead out.
        ("d/second", "above/outside"),
        ("a-first", "d/second"),
        ("z-last", "d/above"),
        ("d/root", "/"),
        // What is missing can be made later, and then the way is open.
        ("d/later", "../not/../../outside"),
        // These have no end.
        ("d/again", "again-too"),
        ("d/again-too", "again"),
        ("d/self", "self"),
    ];
    for (name, target) in kept.iter().chain(&away) {
        symlink(target, root.join(name)).unwrap();
    }
    let overlay = Overlay::new(&root, &[], &[]).unwrap();
    let copy = overlay.root().canonicalize().unwrap();
    for (name, target) in kept {
        assert_eq!(
            fs::read_link(copy.join(name)).unwrap(),
            Path::new(target),
            "{name}"
        );
    }
    for (name, _) in away {
        assert!(
            copy.join(name).symlink_metadata().is_err(),
            "{name} is in the copy"
        );
        assert!(
            overlay.left_out().contains(&PathBuf::from(name)),
            "{name} is not named"
        );
    }
    // The system itself agrees about every link that is left.
    let mut folders = vec![copy.clone()];
    let mut links = 0;
    while let Some(place) = folders.pop() {
        for entry in fs::read_dir(place).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                folders.push(entry.path());
            } else if entry.file_type().unwrap().is_symlink() {
                links += 1;
                if let Ok(real) = entry.path().canonicalize() {
                    assert!(real.starts_with(&copy), "{entry:?}");
                }
            }
        }
    }
    assert_eq!(links, kept.len() + 2);
    drop(folder);
}

/// The system follows so many links and no more, and another program can have another limit. So a longer way does not count.
#[test]
fn a_way_over_too_many_links_is_left_out() {
    let (_folder, root) = project();
    for number in 0..60 {
        symlink(format!("c{}", number + 1), root.join(format!("c{number}"))).unwrap();
    }
    symlink("src/a.txt", root.join("c60")).unwrap();
    let overlay = Overlay::new(&root, &[], &[]).unwrap();
    for number in 0..=60 {
        let name = format!("c{number}");
        // From here to the end there are 61 - number links.
        let is_left_out = 61 - number > 40;
        assert_eq!(
            overlay.root().join(&name).symlink_metadata().is_err(),
            is_left_out,
            "{name}"
        );
        assert_eq!(
            overlay.left_out().contains(&PathBuf::from(&name)),
            is_left_out,
            "{name}"
        );
    }
}

/// Another program changes the project while it is copied: a file and a folder become links to something private and back. What
/// the listing of a folder said about a name can be long over when the name is opened.
#[test]
fn a_link_that_takes_the_place_of_a_file_is_not_followed() {
    use std::sync::atomic::{AtomicBool, Ordering};
    const COPIES: usize = 60;
    let folder = tempfile::tempdir().unwrap();
    let base = folder.path().canonicalize().unwrap();
    let (root, private) = (base.join("project"), base.join("private"));
    for (place, text) in [(root.join("folder"), "own"), (private.clone(), "ιδιωτικό")] {
        fs::create_dir_all(&place).unwrap();
        fs::write(place.join("f"), text).unwrap();
    }
    for number in 0..200 {
        fs::write(root.join(format!("n{number}")), "own").unwrap();
    }
    fs::write(root.join("file"), "own").unwrap();
    symlink(&private, base.join("folder-link")).unwrap();
    symlink(private.join("f"), base.join("file-link")).unwrap();
    let is_over = AtomicBool::new(false);
    let (mut wrong, mut good) = (0, 0);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !is_over.load(Ordering::SeqCst) {
                for name in ["file", "folder"] {
                    let own = root.join(name);
                    let [link, aside] =
                        ["link", "aside"].map(|end| base.join(format!("{name}-{end}")));
                    fs::rename(&own, &aside).unwrap();
                    fs::rename(&link, &own).unwrap();
                    std::thread::sleep(Duration::from_micros(300));
                    fs::rename(&own, &link).unwrap();
                    fs::rename(&aside, &own).unwrap();
                }
            }
        });
        for _ in 0..COPIES {
            // A copy of a project that changes can fail. It never has what is not in the project.
            let Ok(overlay) = Overlay::new(&root, &[], &[]) else {
                continue;
            };
            good += 1;
            for name in ["file", "folder/f"] {
                let place = overlay.root().join(name);
                wrong += usize::from(fs::read(place).is_ok_and(|text| text != b"own"));
            }
        }
        is_over.store(true, Ordering::SeqCst);
    });
    assert_eq!(wrong, 0, "private files in {good} copies");
    assert!(good > 0, "no copy was made at all");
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
        assert!(start.elapsed() < Duration::from_secs(120));
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn what_a_program_said_before_it_went_away_still_reaches_the_proxy() {
    let folder = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (heard, at_the_proxy) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut text = String::new();
            stream.unwrap().read_to_string(&mut text).unwrap();
            if heard.send(text).is_err() {
                return;
            }
        }
    });
    let socket = folder.path().join("proxy");
    let _outside = bridge::Outside::start(&socket, port).unwrap();
    for turn in 0..50 {
        let text = format!("αντίο {turn}");
        let mut program = UnixStream::connect(&socket).unwrap();
        program.write_all(text.as_bytes()).unwrap();
        drop(program);
        let got = at_the_proxy.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(got, text);
    }
    // One that is silent for longer than the relay waits before it asks again is not cut, and nothing comes twice.
    let mut slow = UnixStream::connect(&socket).unwrap();
    for part in ["αργά", " και ", "slowly"] {
        std::thread::sleep(Duration::from_millis(1_200));
        slow.write_all(part.as_bytes()).unwrap();
    }
    std::thread::sleep(Duration::from_millis(1_200));
    drop(slow);
    let got = at_the_proxy.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(got, "αργά και slowly");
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
