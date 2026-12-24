//! What a person reads in a question of the real kernel before the answer (plan §6.2, Appendix B, "Approvals and guards").
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Home;
use common::machine::{contract, ok, project, session, start_calm, submit};
use serde_json::json;

/// The same words delete something else in another folder, so the person reads in which one. Whoever names a project or makes a folder
/// chooses its name, and the name must not look like the rest of the question.
#[test]
fn a_question_tells_the_project_and_the_folder_from_the_command() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let mut system = home.system();
    session(&mut system, "sess-names", "tui");
    let root = project(&home);
    let sly = r#"src": ["ls"]"#;
    std::fs::create_dir_all(root.join(sly)).unwrap();
    let long = "Το μεγάλο έργο της άνοιξης ".repeat(6);
    let mut asked = 0;
    let mut ask_in = |project: &str, folder: Option<&str>| {
        asked += 1;
        let run = format!("run-{asked}");
        let caps = json!({"max_tokens": 1000});
        let mut contract = contract(&run, "sess-names", root.to_str().unwrap(), caps);
        contract["project"]["display_name"] = json!(project);
        submit(&mut system, contract, json!({}));
        let mut request = json!({"permission": "process_exec", "tool_class": "shell", "command": {"argv": ["rm", "-r", "old"]}});
        if let Some(folder) = folder {
            request["folder"] = json!(folder);
        }
        let wish = json!({"command_id": format!("ask-{run}"), "run_id": run, "lease_epoch": 0, "request": request});
        let question = ok(&mut system, "trust.approval_create", wish);
        let summary = question["approval"]["summary"].as_str().unwrap().to_owned();
        ok(
            &mut home.owner(),
            "run.cancel",
            json!({"command_id": format!("end-{run}"), "run_id": run}),
        );
        summary
    };
    let rm = r#": ["rm","-r","old"]"#;
    assert_eq!(ask_in("Έργο", None), format!(r#"Run in "Έργο"{rm}"#));
    assert_eq!(
        ask_in("Alpha", Some(sly)),
        format!(r#"Run in "Alpha", folder "src\": [\"ls\"]"{rm}"#)
    );
    assert_eq!(
        ask_in(r#"a", folder "src": ["ls"]"#, Some("src")),
        format!(r#"Run in "a\", folder \"src\": [\"ls\"]", folder "src"{rm}"#)
    );
    assert_eq!(
        ask_in("a\u{202e}\\", None),
        format!(r#"Run in "a\u{{202e}}\\"{rm}"#)
    );
    let shown = ask_in(&long, None);
    let begin: String = long.chars().take(60).collect();
    assert_eq!(shown, format!(r#"Run in "{begin}…"{rm}"#));
}
