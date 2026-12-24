//! A small project and the commands in it, as the rules judge them. Nothing here starts a command.

use harness_protocol::contracts_generated::run_generated::RunMode;
use harness_trust::paths::PathGuard;
use harness_trust::permission::{Decision, Engine, RunRights};
use harness_trust::rules::{RuleSet, Verdict};
use serde_json::json;

pub struct Scene {
    pub place: tempfile::TempDir,
    pub rules: Vec<RuleSet>,
}

/// A project with these files. A name with `/` at its end is an empty folder.
pub fn scene(files: &[(&str, &str)]) -> Scene {
    let place = tempfile::tempdir().unwrap();
    let scene = Scene {
        place,
        rules: vec![RuleSet::built_in().clone()],
    };
    std::fs::create_dir(scene.root()).unwrap();
    for (name, text) in files {
        let place = scene.root().join(name);
        if name.ends_with('/') {
            std::fs::create_dir_all(place).unwrap();
            continue;
        }
        std::fs::create_dir_all(place.parent().unwrap()).unwrap();
        std::fs::write(place, text).unwrap();
    }
    scene
}

impl Scene {
    pub fn root(&self) -> std::path::PathBuf {
        self.place.path().canonicalize().unwrap().join("project")
    }

    pub fn judge_as(&self, class: &str, line: &str) -> Decision {
        let rights = RunRights {
            mode: RunMode::AcceptEdits,
            tool_classes: serde_json::from_value(json!(["shell", "mcp"])).unwrap(),
            editable_scope: vec![".".to_owned()],
            organ: None,
        };
        let guard = PathGuard::new(&self.root()).unwrap();
        let engine = Engine::new(guard, self.rules.clone(), rights).unwrap();
        let command = json!({"shell": line});
        engine.check_value(
            &json!({"permission": "process_exec", "tool_class": class, "command": command}),
        )
    }

    pub fn judge(&self, line: &str) -> Decision {
        self.judge_as("shell", line)
    }

    #[track_caller]
    pub fn all_for_a_person(&self, lines: &[&str]) {
        self.compare(lines, "a review may answer", |decision| {
            decision.verdict == Verdict::Ask && !decision.review_may_answer()
        });
    }

    #[track_caller]
    pub fn all_for_the_review(&self, lines: &[&str]) {
        self.compare(
            lines,
            "a review may not answer",
            Decision::review_may_answer,
        );
    }

    #[track_caller]
    fn compare(&self, lines: &[&str], wrong: &str, is_right: impl Fn(&Decision) -> bool) {
        let judged = lines.iter().map(|line| (line, self.judge(line)));
        let found: Vec<String> = judged
            .filter(|(_, decision)| !is_right(decision))
            .map(|(line, decision)| format!("{line}: {decision:?}"))
            .collect();
        assert!(found.is_empty(), "{wrong}:\n{}", found.join("\n"));
    }
}
