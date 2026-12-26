//! What the papers of the desktop say: the numbers of the app that was built, and a guide whose commands, files and words are those of the code.
use desktop_core::program::ENV_NAME;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("the checkout")
        .to_path_buf()
}

fn text(path: &str) -> String {
    fs::read_to_string(root().join(path)).unwrap_or_else(|error| panic!("{path}: {error}"))
}

fn numbers() -> Value {
    serde_json::from_str(&text("docs/desktop.measured.json"))
        .expect("the file of build.sh --measure")
}

fn number(of: &Value, name: &str) -> u64 {
    of[name]
        .as_u64()
        .unwrap_or_else(|| panic!("{name} is no number"))
}

#[test]
fn the_numbers_are_of_a_release_build_with_machine_and_date() {
    let found = numbers();
    assert!(
        found["build"]
            .as_str()
            .is_some_and(|build| build.starts_with("release"))
    );
    assert!(
        found["measured_utc"]
            .as_str()
            .is_some_and(|day| day.len() == 20 && day.ends_with('Z'))
    );
    for name in ["chip", "macos"] {
        assert!(
            found["machine"][name]
                .as_str()
                .is_some_and(|word| !word.is_empty()),
            "{name}"
        );
    }
    assert!(number(&found, "runs") >= 5);
    for name in [
        "median_shell_kib",
        "median_web_kib",
        "median_web_view_kib",
        "median_served_ms",
    ] {
        assert!(number(&found, name) > 0, "{name}");
    }
    assert!(number(&found, "median_signed_in_ms") >= number(&found, "median_served_ms"));
}

#[test]
fn the_app_that_was_measured_is_smaller_than_the_aim_of_the_plan() {
    let found = numbers();
    let app = number(&found, "app_bytes");
    assert!(app > number(&found, "program_bytes"));
    assert!(
        app < 15_000_000,
        "{app} bytes, and the first aim is about 15 MB"
    );
}

#[test]
fn the_guide_names_files_places_and_words_that_are_there() {
    let guide = text("docs/guides/DESKTOP.md");
    for path in [
        "apps/desktop/build.sh",
        "apps/desktop/Cargo.toml",
        "docs/desktop.measured.json",
        "apps/web/e2e/first.spec.ts",
        "apps/web/e2e/fragment.spec.ts",
    ] {
        let name = path.rsplit('/').next().unwrap_or(path);
        assert!(guide.contains(name), "the guide does not name {path}");
        assert!(root().join(path).is_file(), "{path} is gone");
    }
    assert!(
        guide.contains("core/src/bridge.rs")
            && root().join("apps/desktop/core/src/bridge.rs").is_file()
    );
    assert!(guide.contains(ENV_NAME));
    let places: Vec<_> = [ENV_NAME, "program.json", "$APP_HOME/program/current/bin"]
        .iter()
        .map(|place| {
            guide
                .find(place)
                .expect("each place where the program is looked for")
        })
        .collect();
    assert!(
        places.is_sorted(),
        "the guide has another order than the code"
    );
    for word in [
        "--check FILE",
        "--measure",
        "pending-live",
        "desktop.json",
        "first-guide.json",
    ] {
        assert!(guide.contains(word), "{word}");
    }
}
