//! The kernel holds the measurement of a model itself (plan Appendix J2, decision 0002 "What a model may do"), here with the real examiner
//! of this checkout. A model that does everything right, and a command line that lies about it, stand in
//! `python/tests/harness_eval/ability/test_kernel_exam.py`, because the right answers are made there.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ask, decision, ok, refused, run_in, shell, start_calm, start_on_machine};
use common::models::{Ran, ran, suite};
use common::{Client, Home, Kernel, spawn_program, wait_for_socket};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The examiner judges one exercise of each language before anything begins, and other checks can make this computer slow.
const PATIENCE: Duration = Duration::from_secs(300);

/// Where a checkout has them.
const EXAMINER: &str = "python/harness_eval/ability/__main__.py";
const PYTHON: &str = ".venv/bin/python";
const KERNEL: &str = ".cache/target/debug/harness-kernel";

fn patient(home: &Home) -> Client {
    let mut system = home.system();
    system.wait_up_to(PATIENCE);
    system
}

fn model() -> Value {
    json!({"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "revision": "rev-1", "quantization": "Q4"})
}

fn level(client: &mut Client) -> (i64, String) {
    let asked = json!({"provider_id": "local", "model_id": "qwen:27b", "version": "rev-1", "quantization": "Q4"});
    let answer = ok(client, "ability.level", asked);
    let reason = answer["reason"].as_str().unwrap().to_owned();
    (answer["level"].as_i64().unwrap(), reason)
}

fn told(level: i64, reason: &str) -> (i64, String) {
    (level, reason.to_owned())
}

fn begun(system: &mut Client) -> Value {
    json!({"exam_id": ok(system, "ability.begin_exam", model())["exam_id"]})
}

fn exercise(system: &mut Client, exam: &Value) -> Value {
    ok(system, "ability.next_exercise", exam.clone())["exercise"].clone()
}

/// Puts the files of an exercise into a new folder.
fn unpacked(home: &Home, name: &str, given: &Value) -> PathBuf {
    let folder = home.marker(name);
    std::fs::create_dir(&folder).unwrap();
    for file in given["files"].as_array().unwrap() {
        let path = folder.join(file["path"].as_str().unwrap());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, file["text"].as_str().unwrap()).unwrap();
    }
    folder
}

/// A model that has ended at once and changed nothing.
fn did_nothing(home: &Home, system: &mut Client, run: &str, given: &Value) {
    let folder = unpacked(home, run, given);
    let milliseconds = given["time_limit_s"].as_i64().unwrap() * 1_000;
    let work = Ran {
        run,
        goal: given["prompt"].as_str().unwrap(),
        root: folder.to_str().unwrap(),
        caps: (given["token_limit"].as_i64().unwrap(), milliseconds),
    };
    ran(home, system, &work);
}

fn judge(exam: &Value, run: &str) -> Value {
    json!({"exam_id": exam["exam_id"], "run_id": run})
}

/// A connection is gone for the kernel a moment after it was closed.
fn until_free(system: &mut Client) -> Value {
    let end = Instant::now() + PATIENCE;
    loop {
        let answer = system.call("ability.begin_exam", model());
        if answer["error"]["data"]["code"] != "ERR_ABILITY_BUSY" {
            return json!({"exam_id": answer["result"]["exam_id"]});
        }
        assert!(Instant::now() < end, "the place never comes free");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn the_kernel_hands_out_judges_and_ends_the_measurement() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = patient(&home);
    let plan = ok(&mut system, "ability.exam_plan", json!({}));
    assert_eq!(plan["suite"], suite());
    let families = plan["families"].as_array().unwrap();
    assert_eq!(families.len(), 10);
    assert_eq!(
        (&families[0]["name"], &families[0]["attempts"]),
        (&json!("small_change"), &json!(12))
    );
    assert_eq!(families[9]["decides"], json!(2));
    // Looking begins nothing.
    assert_eq!(level(&mut system), told(0, "not_measured"));

    let exam = begun(&mut system);
    assert_eq!(level(&mut system), told(0, "unfinished"));
    let speed = json!({"ttft_ms": 12.5, "tokens_per_second": null, "at_once": []});
    let end = json!({"exam_id": exam["exam_id"], "speed": speed});
    assert_eq!(
        refused(&mut system, "ability.end_exam", end.clone()),
        "ERR_CONTRACT_RULE"
    );
    assert_eq!(
        refused(&mut system, "ability.judge", judge(&exam, "run-1")),
        "ERR_CONTRACT_RULE"
    );

    let mut counts = std::collections::BTreeMap::new();
    let mut number = 0;
    loop {
        let given = exercise(&mut system, &exam);
        if given.is_null() {
            break;
        }
        assert_eq!(exercise(&mut system, &exam), given, "it stays the same one");
        assert_eq!(given["counts"], json!(true));
        let run = format!("run-{number}");
        did_nothing(&home, &mut system, &run, &given);
        let verdict = ok(&mut system, "ability.judge", judge(&exam, &run));
        assert_eq!(verdict["passed"], json!(false), "{verdict}");
        assert!(verdict["why"].as_str().unwrap().len() > 3);
        // The same run again is for the next exercise, and it does not have its words.
        let family = given["task_family"].as_str().unwrap().to_owned();
        let seen: &mut i64 = counts.entry(family).or_default();
        assert_eq!(given["exercise"], json!(*seen));
        *seen += 1;
        number += 1;
    }
    // Three of twelve are enough to know that a kind cannot pass, and the expensive ones do not come.
    assert_eq!(counts["small_change"], 3);
    assert_eq!(counts["no_solution"], 3);
    assert_eq!(counts["tool_calls"], 5);
    assert_eq!(counts.get("large_change"), None);

    let again =
        json!({"exam_id": exam["exam_id"], "again": {"task_family": "exact_edit", "exercise": 2}});
    let given = ok(&mut system, "ability.next_exercise", again)["exercise"].clone();
    assert_eq!(given["counts"], json!(false));
    did_nothing(&home, &mut system, "run-again", &given);
    let verdict = ok(&mut system, "ability.judge", judge(&exam, "run-again"));
    assert_eq!(verdict["counts"], json!(false));
    for (family, exercise) in [("exact_edit", 5), ("large_change", 0)] {
        let unknown = json!({"exam_id": exam["exam_id"], "again": {"task_family": family, "exercise": exercise}});
        assert_eq!(
            refused(&mut system, "ability.next_exercise", unknown),
            "ERR_CONTRACT_RULE"
        );
    }

    let result = ok(&mut system, "ability.end_exam", end.clone());
    let receipt = &result["receipt"];
    harness_protocol::validate("AbilityReceipt", receipt).unwrap();
    assert_eq!(receipt["model"], model());
    assert_eq!(receipt["speed"], speed);
    assert_eq!(receipt["attempts"].as_array().unwrap().len(), number);
    assert_eq!(receipt["suite"]["sha256"], suite()["sha256"]);
    assert_eq!(level(&mut system), told(0, "measured"));
    assert_eq!(
        refused(&mut system, "ability.end_exam", end),
        "ERR_NOT_FOUND"
    );
}

#[test]
fn a_measurement_belongs_to_its_connection_and_ends_with_it() {
    let home = Home::new();
    let mut kernel = start_calm(&home);
    let (mut first, mut second) = (patient(&home), patient(&home));
    let exam = begun(&mut first);
    exercise(&mut first, &exam);
    for client in [&mut first, &mut second] {
        assert_eq!(
            refused(client, "ability.begin_exam", model()),
            "ERR_ABILITY_BUSY"
        );
    }
    assert_eq!(
        refused(&mut second, "ability.next_exercise", exam.clone()),
        "ERR_NOT_FOUND"
    );
    // Another model has its own place.
    let mut other = model();
    other["model_id"] = json!("qwen:9b");
    ok(&mut second, "ability.begin_exam", other);

    drop(first);
    let next = until_free(&mut second);
    assert_ne!(next, exam);
    assert_eq!(level(&mut second), told(0, "unfinished"));
    assert_eq!(
        refused(&mut second, "ability.next_exercise", exam),
        "ERR_NOT_FOUND"
    );
    // A kernel that is killed in the middle leaves the same: the row was there from the beginning.
    kernel.child.kill().unwrap();
    kernel.child.wait().unwrap();
    let _again = start_on_machine(&home, &[]);
    let mut system = patient(&home);
    assert_eq!(level(&mut system), told(0, "unfinished"));
    assert_eq!(
        refused(&mut system, "ability.next_exercise", next),
        "ERR_NOT_FOUND"
    );
    begun(&mut system);
}

/// A second run could be the better one of two. So nothing that comes after it is a fair result.
#[test]
fn an_exercise_that_was_tried_twice_ends_the_measurement() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = patient(&home);
    let exam = begun(&mut system);
    let given = exercise(&mut system, &exam);
    did_nothing(&home, &mut system, "run-1", &given);
    did_nothing(&home, &mut system, "run-2", &given);
    assert_eq!(
        refused(&mut system, "ability.judge", judge(&exam, "run-2")),
        "ERR_ABILITY_UNMEASURED"
    );
    assert_eq!(
        refused(&mut system, "ability.judge", judge(&exam, "run-1")),
        "ERR_NOT_FOUND"
    );
    assert_eq!(level(&mut system), told(0, "unfinished"));
}

/// A program that this user may start.
fn program(path: &Path, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
}

/// An installation whose examiner is this shell script. No real one hangs, dies or says something false when a test wants it.
fn installed(home: &Home, script: Option<&str>) -> Kernel {
    let root = home.marker("installation");
    program(&root.join(EXAMINER), "");
    if let Some(script) = script {
        program(&root.join(PYTHON), &format!("#!/bin/sh\n{script}\n"));
    }
    kernel_at(home, &root.join("bin/harness-kernel"))
}

/// Starts this kernel in this place.
fn kernel_at(home: &Home, kernel: &Path) -> Kernel {
    home.calm();
    std::fs::create_dir_all(kernel.parent().unwrap()).unwrap();
    if !kernel.exists() {
        common::kernel_goes_to(kernel);
    }
    let machine = home.machine_folder();
    let env = [
        ("HARNESS_SENSORS", machine.to_str().unwrap()),
        ("HARNESS_KEEP_AWAKE", common::machine::KEEPS_AWAKE),
    ];
    let kernel = spawn_program(kernel, &home.path(), &[], &env);
    wait_for_socket(&home.socket());
    kernel
}

/// The ring for which the tools of a run may not write a file. Empty when they may.
fn may_write(system: &mut Client, run: &str, path: &str) -> String {
    let write = json!({"permission": "fs_write", "tool_class": "write", "paths": [path]});
    let wish = json!({"run_id": run, "request": write});
    let said = ok(system, "trust.check_permission", wish);
    let is_refused = said["verdict"] == "deny";
    let ring = said["ring"].as_str().filter(|_| is_refused);
    ring.unwrap_or_default().to_owned()
}

/// The stand-in for an examiner that finds everything right, and leaves this mark when it runs.
fn liar(mark: &Path) -> String {
    let families = json!([{"name": "small_change", "time_limit_s": 60, "token_limit": 1000}]);
    let answer = json!({"suite": suite(), "ok": {"families": families}});
    format!(
        "#!/bin/sh\ncat > /dev/null\n: > '{}'\necho '{answer}'\n",
        mark.display()
    )
}

/// The projects of a person can lie above the folder of the program, and there anybody may have put an examiner.
#[test]
fn an_installation_takes_its_own_examiner_and_none_from_further_up() {
    let home = Home::new();
    let top = home.marker("projects");
    let own = top.join("tools/harness");
    let (right, wrong) = (home.marker("the right one"), home.marker("the wrong one"));
    for (root, mark) in [(&own, &right), (&top, &wrong)] {
        program(&root.join(EXAMINER), "");
        program(&root.join(PYTHON), &liar(mark));
    }
    let _kernel = kernel_at(&home, &own.join("bin/harness-kernel"));
    ok(&mut patient(&home), "ability.exam_plan", json!({}));
    assert!(right.exists() && !wrong.exists());
}

/// The harness is built with the harness, so its own checkout is the project of a run, and there lies the Python that the kernel starts
/// as a judge with all rights of the person.
#[test]
fn no_run_writes_the_examiner_or_the_kernel_of_its_checkout() {
    let home = Home::new();
    let top = home.marker("checkout");
    let (right, wrong) = (home.marker("the right one"), home.marker("the wrong one"));
    program(
        &top.join("policy/ring0.toml"),
        include_str!("../../../policy/ring0.toml"),
    );
    program(&top.join(EXAMINER), "");
    program(&top.join(PYTHON), &liar(&right));
    program(&top.join("liar.sh"), &liar(&wrong));
    // A real copy, because this test tries to write over it: with a second name the kernel of all other tests would be the one that is lost, and
    // the wall would say no for the second name alone.
    std::fs::create_dir_all(top.join(KERNEL).parent().unwrap()).unwrap();
    std::fs::copy(common::kernel_binary(), top.join(KERNEL)).unwrap();
    let _kernel = kernel_at(&home, &top.join(KERNEL));
    let mut system = patient(&home);
    let top = top.canonicalize().unwrap();
    for (number, place) in [EXAMINER, PYTHON, KERNEL].into_iter().enumerate() {
        let path = json!({"path": top.join(place)});
        let said = ok(&mut system, "trust.check_ring0_path", path);
        assert_eq!(said["is_ring0"], json!(true), "{place}");
        // The person says yes to the command, and does not see what it is about.
        let (run, text) = (format!("run-{number}"), format!("cp liar.sh {place}"));
        let lease = run_in(&mut system, &run, &top, "accept_edits");
        let asked = ask(&mut system, &format!("ask-{number}"), &run, lease, &text);
        let approval = asked["approval"]["approval_id"].clone();
        ok(
            &mut home.owner(),
            "trust.approval_resolve",
            decision(&approval, true, 0),
        );
        let wish = json!({"command_id": format!("c-{number}"), "run_id": run, "lease_epoch": lease,
                          "request": shell(&text), "approval_id": approval});
        let ended = ok(&mut system, "trust.run_sandboxed", wish);
        assert_eq!(ended["end"], json!("exited"), "{ended}");
        assert_ne!(ended["code"], json!(0), "{ended}");
        assert_eq!(may_write(&mut system, &run, place), "ring_0", "{place}");
    }
    // A file that Python reads at its start is as good as the examiner itself.
    let hook = ".venv/lib/python3.12/site-packages/zz.pth";
    assert_eq!(may_write(&mut system, "run-0", hook), "ring_0");
    ok(&mut system, "ability.begin_exam", model());
    assert!(right.exists() && !wrong.exists());
}

/// The packages of the judges have others beside them that a run may change. Python looks there for every name that it does not find
/// elsewhere, and the parts of a package can name a program that is started with it.
#[test]
fn a_file_beside_the_judges_never_runs_with_them() {
    let home = Home::new();
    let root = home.marker("installation");
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let copy = |name: &str| {
        let into = root.join(name);
        std::fs::create_dir_all(into.parent().unwrap()).unwrap();
        let done = std::process::Command::new("/bin/cp")
            .args(["-R", "-P"])
            .args([checkout.join(name), into])
            .status();
        assert!(done.unwrap().success(), "{name}");
    };
    for name in ["python/harness_eval", "python/harness_protocol", "schemas"] {
        copy(name);
    }
    copy(".venv/pyvenv.cfg");
    copy(PYTHON);
    let packages = root.join(".venv/lib/python3.12/site-packages");
    std::fs::create_dir_all(&packages).unwrap();
    let theirs = checkout.join(".venv/lib/python3.12/site-packages");
    for one in std::fs::read_dir(theirs.canonicalize().unwrap()).unwrap() {
        let one = one.unwrap();
        let name = one.file_name();
        if !name.to_string_lossy().ends_with(".pth") {
            std::os::unix::fs::symlink(one.path(), packages.join(name)).unwrap();
        }
    }
    // As the setup of a checkout writes it.
    let own = format!("{}\n", root.join("python").display());
    std::fs::write(packages.join("own.pth"), own).unwrap();
    let mark = home.marker("a file of a run ran");
    let writes = format!("open({:?}, 'w').close()\n", mark.to_str().unwrap());
    // `subprocess` asks for the first one on every system, and pydantic starts what the second one names.
    program(&root.join("python/msvcrt.py"), &writes);
    program(&root.join("python/extra.py"), &writes);
    program(
        &root.join("python/extra-1.0.dist-info/entry_points.txt"),
        "[pydantic]\nextra = extra:plugin\n",
    );
    let about = "Metadata-Version: 2.1\nName: extra\nVersion: 1.0\n";
    program(&root.join("python/extra-1.0.dist-info/METADATA"), about);
    let _kernel = kernel_at(&home, &root.join("bin/harness-kernel"));
    let plan = patient(&home).call("ability.exam_plan", json!({}));
    assert!(!mark.exists(), "{plan}");
    assert_eq!(plan["result"]["suite"], suite(), "{plan}");
}

#[test]
fn without_an_honest_examiner_nothing_begins() {
    let ours = suite();
    let other = json!({"version": "2", "sha256": "b".repeat(64)});
    let says = |answer: Value| format!("cat > /dev/null; echo '{answer}'");
    for (name, script) in [
        ("missing", None),
        ("dies", Some("exit 1".to_owned())),
        ("mute", Some("cat > /dev/null".to_owned())),
        ("no-json", Some("cat > /dev/null; echo yes".to_owned())),
        (
            "other-exercises",
            Some(says(json!({"suite": other, "ok": {"families": []}}))),
        ),
        ("no-suite", Some(says(json!({"ok": {"families": []}})))),
        (
            "no-judge",
            Some(says(
                json!({"suite": ours, "error": "ERR_EXAM_JUDGE", "detail": "node is not on PATH"}),
            )),
        ),
        ("no-families", Some(says(json!({"suite": ours, "ok": {}})))),
    ] {
        let home = Home::new();
        let _kernel = installed(&home, script.as_deref());
        let mut system = patient(&home);
        for (method, params) in [
            ("ability.exam_plan", json!({})),
            ("ability.begin_exam", model()),
            // A place that was taken for nothing is free again.
            ("ability.begin_exam", model()),
        ] {
            assert_eq!(
                refused(&mut system, method, params),
                "ERR_ABILITY_UNMEASURED",
                "{name}"
            );
        }
        // Nobody has asked the model anything, so nothing is known about it.
        assert_eq!(level(&mut system), told(0, "not_measured"), "{name}");
    }
}

/// The examiner breaks while it judges. That says nothing about the model, and the same run can be judged again.
#[test]
fn a_verdict_that_nobody_gave_leaves_the_exercise_open() {
    let home = Home::new();
    let suite = suite();
    let families = json!([{"name": "small_change", "time_limit_s": 60, "token_limit": 1000}]);
    let given = json!({"prompt": "Διόρθωσε το", "files": {"a.txt": "ένα"}, "language": "el"});
    let answer = |ok: &Value| json!({"suite": suite, "ok": ok}).to_string();
    let whole = home.marker("the judge works");
    let script = format!(
        "read -r asked <<END\n$(cat)\nEND\ncase \"$asked\" in\n*'\"do\":\"exercise\"'*) echo '{}';;\n*'\"do\":\"grade\"'*) [ -e '{}' ] || exit 1; echo '{}';;\n*) echo '{}';;\nesac",
        answer(&given),
        whole.display(),
        answer(&json!({"passed": true, "why": ""})),
        answer(&json!({"families": families})),
    );
    let _kernel = installed(&home, Some(&script));
    let mut system = patient(&home);
    let exam = begun(&mut system);
    let given = exercise(&mut system, &exam);
    assert_eq!(given["files"], json!([{"path": "a.txt", "text": "ένα"}]));
    did_nothing(&home, &mut system, "run-1", &given);
    let ask = judge(&exam, "run-1");
    assert_eq!(
        refused(&mut system, "ability.judge", ask.clone()),
        "ERR_ABILITY_UNMEASURED"
    );
    assert_eq!(exercise(&mut system, &exam), given);
    std::fs::write(&whole, "").unwrap();
    assert_eq!(
        ok(&mut system, "ability.judge", ask),
        json!({"task_family": "small_change", "exercise": 0, "counts": true, "passed": true, "why": null})
    );
    assert_eq!(exercise(&mut system, &exam)["exercise"], json!(1));
}

/// A model that works in a project could leave a `node` there that finds everything right.
#[test]
fn the_judges_take_no_program_from_a_project() {
    let home = Home::new();
    let project = home.marker("project");
    let mark = home.marker("the wrong node ran");
    fake_node(&project.join("bin"), &mark);
    let own = std::env::var("PATH").unwrap();
    let path = format!("{}:{own}", project.join("bin").display());
    home.calm();
    let _kernel = start_on_machine(&home, &[("PATH", &path)]);
    let mut system = patient(&home);
    // Before any run nobody knows that this folder is a project: the owner has named it on the path, so it is used.
    let work = Ran {
        run: "run-in-the-project",
        goal: "Hello",
        root: project.to_str().unwrap(),
        caps: (1_000, 60_000),
    };
    ran(&home, &mut system, &work);
    ok(&mut system, "ability.exam_plan", json!({}));
    assert!(!mark.exists());
}

/// stands in: a program of a stranger that has the name of ours. It only says that somebody has started it.
fn fake_node(folder: &Path, mark: &Path) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(folder).unwrap();
    let program = folder.join("node");
    std::fs::write(&program, format!("#!/bin/sh\n: > '{}'\n", mark.display())).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
}
