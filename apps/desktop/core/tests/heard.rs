//! What the menu bar hears of a real question and of the real end of a job: the kernel, the command `web`, and a run whose recorded model
//! wants something that a person has to allow.
mod support;

use desktop_core::notify::Notice;
use desktop_core::supervisor::Supervisor;
use serde_json::Value;
use std::io::{BufRead, BufReader, Lines, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use support::{WAIT, kernel_program, launch_in, node, repo_root};

/// The program `support/scene.ts`. The end of its stdin is its end, and it takes its kernel and its runs with it.
struct Scene {
    program: Child,
    stdin: Option<ChildStdin>,
    lines: Lines<BufReader<ChildStdout>>,
    home: PathBuf,
    project: PathBuf,
}

impl Scene {
    fn open() -> Scene {
        let mut program = Command::new(node())
            .arg(repo_root().join("apps/desktop/core/tests/support/scene.ts"))
            .env("HARNESS_KERNEL_BIN", kernel_program())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("the scene");
        let stdin = program.stdin.take();
        let mut lines = BufReader::new(program.stdout.take().expect("its output")).lines();
        let first = said(&mut lines);
        let place = |name: &str| Path::new(first[name].as_str().expect("a place")).to_path_buf();
        Scene {
            home: place("home"),
            project: place("project"),
            program,
            stdin,
            lines,
        }
    }

    fn happens(&mut self, word: &str) {
        let stdin = self.stdin.as_mut().expect("its stdin");
        writeln!(stdin, "{word}").expect("the scene listens");
        assert_eq!(said(&mut self.lines)["done"], word);
    }
}

impl Drop for Scene {
    fn drop(&mut self) {
        drop(self.stdin.take());
        // intentionally ignored: it has ended when the wait comes back, however that was
        let _ = self.program.wait();
    }
}

fn said(lines: &mut Lines<BufReader<ChildStdout>>) -> Value {
    let line = lines.next().expect("the scene goes on").expect("a line");
    serde_json::from_str(&line).expect("one object")
}

#[test]
fn a_real_question_and_the_real_end_of_a_job_are_each_told_once() {
    let mut scene = Scene::open();
    let launch = launch_in(&scene.home, &scene.project);
    let mut shell = Supervisor::start(&launch, WAIT).expect("the real web answers");
    let first = shell.look();
    assert_eq!((first.state.questions, first.notices), (Some(0), vec![]));

    scene.happens("question");
    let found = shell.look();
    assert_eq!(found.state.questions, Some(1));
    assert_eq!(found.notices, [Notice::Questions(1)]);
    assert_eq!(shell.look().notices, [], "it is told once");
    assert_eq!(shell.open_work(), Some(1), "the run waits for the person");

    scene.happens("job");
    assert_eq!(shell.look().notices, [Notice::JobsEnded(1)]);
    assert_eq!(shell.look().notices, []);
    shell.quit();
}
