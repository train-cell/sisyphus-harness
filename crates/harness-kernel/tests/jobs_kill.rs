//! A kernel killed at each step of the start and of the end of a job (plan §7.6, §8.4): no job runs that nobody knows, none is run a second
//! time by itself, and the session hears of each one exactly once.
#![cfg(target_os = "macos")]
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::Home;
use common::jobs::{a_run, approved_job, job_request, output_of, told, wait_for_state};
use common::kills::{armed, assert_proof, killed_at_a_fault_point, wait_death};
use common::machine::{ok, project, refused, start_with_vault};
use common::sandbox::{RUN, wait_for};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// It counts how often it ran, and goes on for a moment.
const WORK: &str = "echo once >> count.txt; echo said; sleep 1; echo twice >> late.txt";

struct Scene {
    home: Home,
    root: PathBuf,
    session: String,
    request: Value,
}

/// A run whose job has the yes of the owner. No kernel runs.
fn scene() -> Scene {
    let home = Home::new();
    let mut kernel = start_with_vault(&home, &[]);
    let root = project(&home);
    let (_, lease, session) = a_run(&home, &root);
    let approval = approved_job(&home, "job-q", lease, WORK, None);
    kernel.stop();
    Scene {
        request: job_request("job-1", lease, WORK, &approval, None),
        home,
        root,
        session,
    }
}

impl Scene {
    /// Starts the job in a kernel that dies at this point, and says whether the start was answered before.
    fn killed_at(&self, point: &str) -> bool {
        let marker = self.home.marker(&format!("marker-{point}"));
        let armed = armed(point);
        let fault = [
            ("HARNESS_FAULT", armed.as_str()),
            ("HARNESS_FAULT_MARKER", marker.to_str().unwrap()),
        ];
        let mut doomed = start_with_vault(&self.home, &fault);
        let mut client = self.home.system();
        let line = json!({"jsonrpc": "2.0", "id": "doomed-1", "method": "jobs.start", "params": self.request});
        client.send_raw(&line.to_string());
        let answer = client.read_raw();
        assert!(killed_at_a_fault_point(wait_death(&mut doomed)), "{point}");
        assert_proof(&marker, point, doomed.child.id());
        answer.is_some()
    }

    fn count(&self) -> usize {
        std::fs::read_to_string(self.root.join("count.txt")).map_or(0, |text| text.lines().count())
    }

    fn jobs(&self) -> Vec<Value> {
        let listed = ok(&mut self.home.owner(), "jobs.list", json!({"limit": 10}));
        listed.as_array().unwrap().clone()
    }

    fn told(&self) -> Vec<Value> {
        told(&mut self.home.system(), &self.session)
    }

    fn effects(&self) -> Vec<Value> {
        let review = ok(
            &mut self.home.system(),
            "run.review",
            json!({"run_id": RUN}),
        );
        review["effects"].as_array().unwrap().clone()
    }
}

#[test]
fn a_job_killed_before_its_effect_starts_with_the_retry_and_the_same_yes() {
    let scene = scene();
    assert!(!scene.killed_at("kernel.job.after_intent"));
    assert_eq!(scene.count(), 0);
    let _kernel = start_with_vault(&scene.home, &[]);
    assert_eq!(
        (scene.jobs(), scene.told(), scene.effects()),
        (vec![], vec![], vec![])
    );
    let started = ok(
        &mut scene.home.system(),
        "jobs.start",
        scene.request.clone(),
    );
    let job_id = started["job_id"].as_str().unwrap();
    wait_for_state(&mut scene.home.owner(), job_id, "ended");
    assert_eq!((scene.count(), scene.told().len()), (1, 1));
}

/// From the moment that the yes is used, a person has to look: the effect says so. The job is in the list from the moment that its command
/// can run, and its end is told.
#[test]
fn a_job_killed_after_its_effect_is_known_told_once_and_never_run_again_by_itself() {
    // The point, whether the job is known, and how often its command can have run.
    let points = [
        ("kernel.job.after_effect", false, 0..=0),
        ("kernel.job.after_dispatch", false, 0..=0),
        ("kernel.job.after_row", true, 0..=0),
        ("kernel.job.after_start", true, 0..=1),
        ("kernel.job.after_confirm", true, 0..=1),
    ];
    for (point, is_known, runs) in points {
        let scene = scene();
        assert!(!scene.killed_at(point), "{point}: nobody was answered");
        let mut kernel = start_with_vault(&scene.home, &[]);
        assert!(runs.contains(&scene.count()), "{point}: {}", scene.count());
        let jobs = scene.jobs();
        assert_eq!(jobs.len(), usize::from(is_known), "{point}: {jobs:?}");
        assert!(
            jobs.iter().all(|job| job["state"] == json!("lost")),
            "{point}: {jobs:?}"
        );
        let told = scene.told();
        assert_eq!(told.len(), usize::from(is_known), "{point}: {told:?}");
        assert!(
            told.iter().all(|one| one["end"] == json!("lost")),
            "{point}"
        );
        let effects = scene.effects();
        let state = if point.ends_with("confirm") {
            "confirmed"
        } else {
            "unknown"
        };
        assert_eq!(effects.len(), 1, "{point}: {effects:?}");
        assert_eq!(effects[0]["state"], json!(state), "{point}");
        // The same call again starts nothing, and nothing of the job goes on.
        let before = scene.count();
        let code = refused(
            &mut scene.home.system(),
            "jobs.start",
            scene.request.clone(),
        );
        assert_eq!(code, "ERR_NEEDS_REVIEW", "{point}");
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(
            (scene.count(), scene.root.join("late.txt").exists()),
            (before, false),
            "{point}"
        );
        // Another start tells nothing a second time.
        kernel.stop();
        let _third = start_with_vault(&scene.home, &[]);
        assert_eq!(scene.told().len(), usize::from(is_known), "{point}");
    }
}

/// The end of a job: its output, its row and the message to the session. The last two are one step, so there is no end that nobody is told
/// and no message about a job that still runs.
#[test]
fn a_kernel_killed_at_the_end_of_a_job_tells_its_session_once() {
    let points = [
        ("kernel.job.after_run", "lost"),
        ("kernel.job.after_output", "lost"),
        ("ledger.job.before_message", "lost"),
        ("kernel.job.after_end", "exited"),
    ];
    for (point, end) in points {
        let scene = scene();
        assert!(scene.killed_at(point), "{point}: the start was answered");
        let mut kernel = start_with_vault(&scene.home, &[]);
        assert_eq!(scene.count(), 1, "{point}");
        let told = scene.told();
        assert_eq!(told.len(), 1, "{point}: {told:?}");
        assert_eq!(told[0]["end"], json!(end), "{point}");
        let state = if end == "lost" { "lost" } else { "ended" };
        let jobs = scene.jobs();
        assert_eq!(
            (jobs.len(), &jobs[0]["state"]),
            (1, &json!(state)),
            "{point}"
        );
        // A retry of the call is answered with the first answer, and no second job starts.
        let again = ok(
            &mut scene.home.system(),
            "jobs.start",
            scene.request.clone(),
        );
        assert_eq!(again["job_id"], jobs[0]["job_id"], "{point}");
        assert_eq!((scene.count(), scene.jobs().len()), (1, 1), "{point}");
        if state == "ended" {
            let job_id = jobs[0]["job_id"].as_str().unwrap();
            assert_eq!(output_of(&mut scene.home.owner(), job_id), b"said\n");
        }
        kernel.stop();
        let _third = start_with_vault(&scene.home, &[]);
        assert_eq!(scene.told().len(), 1, "{point}");
    }
}

/// The job runs, and the ledger takes no word of the answer to its start. Whoever asks again must not get a second job.
#[test]
fn a_start_whose_answer_was_not_written_down_starts_no_second_job() {
    let scene = scene();
    let go = scene.home.marker("go");
    let point = format!("kernel.job.after_confirm:{}", go.display());
    let _kernel = start_with_vault(&scene.home, &[("HARNESS_HOLD", &point)]);
    let mut system = scene.home.system();
    let other = Connection::open(scene.home.path().join("state/ledger.sqlite")).unwrap();
    std::thread::scope(|scope| {
        let request = scene.request.clone();
        let start = scope.spawn(|| refused(&mut system, "jobs.start", request));
        wait_for(&scene.home.marker("go.here"));
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        std::fs::write(&go, "").unwrap();
        assert_eq!(start.join().unwrap(), "ERR_LOCKED");
        other.execute_batch("ROLLBACK").unwrap();
    });
    // Until the end of the job is written down, the command still runs, and whoever asks is told to come again.
    let deadline = Instant::now() + Duration::from_secs(60);
    let again = loop {
        let request = scene.request.clone();
        let said = refused(&mut scene.home.system(), "jobs.start", request);
        if said != "ERR_PAUSED" || Instant::now() > deadline {
            break said;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(again, "ERR_NEEDS_REVIEW");
    let jobs = scene.jobs();
    assert_eq!(jobs.len(), 1, "{jobs:?}");
    let job_id = jobs[0]["job_id"].as_str().unwrap();
    wait_for_state(&mut scene.home.owner(), job_id, "ended");
    assert_eq!((scene.count(), scene.told().len()), (1, 1));
}

/// A short job can be over before the answer to its start is written down. Whoever sends the start again in that moment comes too early, and
/// takes the answer from nobody.
#[test]
fn a_start_sent_again_between_the_end_of_a_short_job_and_its_answer_spoils_neither() {
    let scene = scene();
    let go = scene.home.marker("go");
    let point = format!("kernel.job.after_confirm:{}", go.display());
    let _kernel = start_with_vault(&scene.home, &[("HARNESS_HOLD", &point)]);
    let mut system = scene.home.system();
    let (again, first) = std::thread::scope(|scope| {
        let request = scene.request.clone();
        let start = scope.spawn(|| system.call("jobs.start", request));
        wait_for(&scene.home.marker("go.here"));
        let job_id = scene.jobs()[0]["job_id"].as_str().unwrap().to_owned();
        wait_for_state(&mut scene.home.owner(), &job_id, "ended");
        let mut other = scene.home.system();
        let again = other.call("jobs.start", scene.request.clone());
        std::fs::write(&go, "").unwrap();
        (again, start.join().unwrap())
    });
    assert_eq!(
        again["error"]["data"]["code"],
        json!("ERR_PAUSED"),
        "{again}"
    );
    assert_eq!(again["error"]["data"]["retry"], json!("safe"), "{again}");
    assert_eq!(first["result"]["state"], json!("ended"), "{first}");
    let mut other = scene.home.system();
    let later = ok(&mut other, "jobs.start", scene.request.clone());
    assert_eq!(later, first["result"]);
    assert_eq!((scene.count(), scene.told().len()), (1, 1));
}
