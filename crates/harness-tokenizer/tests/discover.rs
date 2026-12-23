//! Finding the tokenizer of each model below a folder that belongs to somebody else.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::{TEMPLATE, model, tokenizer};
use harness_protocol::validate;
use harness_tokenizer::count::{Book, CountError, Discovery, NO_TOKENIZER, Verdict};
use serde_json::json;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use tempfile::TempDir;

fn find(root: &Path) -> Discovery {
    Book::default().discover(root, None, &[]).expect("a search")
}

fn reason<'a>(found: &'a Discovery, path: &str) -> &'a str {
    let skipped = found.skipped.iter().find(|skipped| skipped.path == path);
    &skipped
        .unwrap_or_else(|| panic!("{path} is not named: {found:?}"))
        .reason
}

#[test]
fn a_model_is_found_with_its_template_special_tokens_and_digests() {
    let root = TempDir::new().expect("a folder");
    model(
        root.path(),
        "maker/μικρό μοντέλο",
        &tokenizer(&["test"]),
        Some(TEMPLATE),
    );
    let found = find(root.path());
    assert!(found.skipped.is_empty(), "{found:?}");
    let profile = &found.profiles[0].profile;
    assert_eq!(profile.model_id.0, "maker/μικρό μοντέλο");
    assert_eq!(
        profile.tokenizer_file.as_deref(),
        Some("maker/μικρό μοντέλο/tokenizer.json")
    );
    assert_eq!(profile.special_tokens, ["<|start|>", "<|end|>", "<s>"]);
    assert_eq!(profile.tool_serialization, "template_json");
    assert!(profile.chat_template_sha256.is_some() && profile.model_revision.starts_with("files-"));
    assert_eq!(found.profiles[0].parity, Verdict::NotTested);
    validate(
        "TokenizerProfile",
        &serde_json::to_value(profile).expect("JSON"),
    )
    .expect("the contract holds");

    // Another template is another profile, because the same text gives another prompt.
    model(
        root.path(),
        "maker/μικρό μοντέλο",
        &tokenizer(&["test"]),
        Some("{{ messages }}"),
    );
    let other = find(root.path());
    assert_ne!(other.profiles[0].profile.profile_id, profile.profile_id);
    assert_eq!(other.profiles[0].profile.tool_serialization, "unknown");
}

#[test]
fn the_download_cache_with_its_links_is_read_and_names_model_and_revision() {
    let root = TempDir::new().expect("a folder");
    let model_folder = root.path().join("models--maker--small-7b");
    let snapshot = model_folder.join("snapshots/0123abc");
    fs::create_dir_all(&snapshot).expect("a snapshot");
    fs::create_dir_all(model_folder.join("blobs")).expect("the blobs");
    fs::write(
        model_folder.join("blobs/aa"),
        tokenizer(&["test"]).to_string(),
    )
    .expect("a blob");
    fs::write(model_folder.join("blobs/bb"), TEMPLATE).expect("a blob");
    symlink("../../blobs/aa", snapshot.join("tokenizer.json")).expect("a link");
    symlink("../../blobs/bb", snapshot.join("chat_template.jinja")).expect("a link");
    let found = find(root.path());
    assert_eq!(found.profiles.len(), 1, "{found:?}");
    let profile = &found.profiles[0].profile;
    assert_eq!(
        (profile.model_id.0.as_str(), profile.model_revision.as_str()),
        ("maker/small-7b", "0123abc")
    );
    assert!(profile.chat_template_sha256.is_some());
}

#[test]
fn two_revisions_with_a_link_to_the_same_file_are_both_kept() {
    let root = TempDir::new().expect("a folder");
    let model_folder = root.path().join("models--maker--small-7b");
    fs::create_dir_all(model_folder.join("blobs")).expect("the blobs");
    fs::write(
        model_folder.join("blobs/aa"),
        tokenizer(&["test"]).to_string(),
    )
    .expect("a blob");
    for revision in ["0123abc", "4567def"] {
        let snapshot = model_folder.join("snapshots").join(revision);
        fs::create_dir_all(&snapshot).expect("a snapshot");
        symlink("../../blobs/aa", snapshot.join("tokenizer.json")).expect("a link");
    }
    let book = Book::default();
    for _ in 0..2 {
        assert_eq!(
            book.discover(root.path(), None, &[])
                .expect("a search")
                .profiles
                .len(),
            2
        );
        assert_eq!(book.list(Some("maker/small-7b")).expect("a list").len(), 3);
    }
}

#[test]
fn what_cannot_be_used_is_named_with_its_reason_and_the_rest_is_found() {
    let root = TempDir::new().expect("a folder");
    let outside = TempDir::new().expect("another folder");
    fs::write(
        outside.path().join("tokenizer.json"),
        tokenizer(&["secret"]).to_string(),
    )
    .expect("a file");
    model(root.path(), "good", &tokenizer(&["test"]), Some(TEMPLATE));
    let folder = |name: &str| {
        let path = root.path().join(name);
        fs::create_dir_all(&path).expect("a folder");
        path
    };
    fs::write(folder("weights").join("model.gguf"), "x").expect("weights");
    fs::write(folder("broken").join("tokenizer.json"), "{\"model\"").expect("half a file");
    symlink(
        outside.path().join("tokenizer.json"),
        folder("leads-out").join("tokenizer.json"),
    )
    .expect("a link");
    symlink(root.path(), folder("round").join("again")).expect("a link in a circle");
    fs::create_dir_all(root.path().join("a-folder/tokenizer.json"))
        .expect("a folder with the name");
    fs::write(
        model(root.path(), "bad-config", &tokenizer(&["a!"]), None).join("tokenizer_config.json"),
        "{",
    )
    .expect("half a file");
    let far = outside.path().join("chat_template.jinja");
    fs::write(&far, "{{ secret }}").expect("a template");
    let template = model(root.path(), "far-template", &tokenizer(&["b!"]), None);
    symlink(&far, template.join("chat_template.jinja")).expect("a link");
    folder("1/2/3/4/5/6");
    let found = find(root.path());
    let ids: Vec<&str> = found
        .profiles
        .iter()
        .map(|report| report.profile.model_id.0.as_str())
        .collect();
    assert_eq!(ids, ["good"], "{found:?}");
    assert!(reason(&found, "weights").contains("no tokenizer.json"));
    assert!(reason(&found, "broken").contains("not a tokenizer.json"));
    assert!(reason(&found, "leads-out").contains("outside"));
    // Without a word it would look like a model that has no template.
    assert!(reason(&found, "far-template").contains("chat_template.jinja is outside"));
    assert!(reason(&found, "round/again").contains("is a link"));
    assert!(reason(&found, "1/2/3/4/5/6").contains("too deep"));
    assert!(reason(&found, "a-folder").contains("not an ordinary file"));
    assert!(reason(&found, "bad-config").contains("is not JSON"));
    // Nothing of the way to the folder is told.
    let told = serde_json::to_string(&found).expect("JSON");
    assert!(
        !told.contains(root.path().to_str().expect("a path")),
        "{told}"
    );
}

#[test]
fn a_folder_that_is_not_there_is_an_error_and_an_empty_one_is_not() {
    let root = TempDir::new().expect("a folder");
    assert_eq!(
        find(root.path()),
        Discovery {
            profiles: Vec::new(),
            skipped: Vec::new()
        }
    );
    for wrong in [root.path().join("missing"), "relative/folder".into()] {
        assert!(
            matches!(
                Book::default().discover(&wrong, None, &[]),
                Err(CountError::Search(_))
            ),
            "{wrong:?}"
        );
    }
}

#[test]
fn the_list_has_what_was_found_and_always_the_profile_without_a_tokenizer() {
    let root = TempDir::new().expect("a folder");
    let book = Book::default();
    let ids = |model: Option<&str>| -> Vec<String> {
        book.list(model)
            .expect("a list")
            .iter()
            .map(|report| report.profile.model_id.0.clone())
            .collect()
    };
    assert_eq!(ids(None), ["any model"]);
    for name in ["one", "two"] {
        model(root.path(), name, &tokenizer(&[name]), Some(TEMPLATE));
    }
    book.discover(root.path(), None, &[]).expect("a search");
    // Looking twice makes nothing twice.
    book.discover(root.path(), None, &[]).expect("a search");
    assert_eq!(ids(None).len(), 3);
    assert_eq!(ids(Some("two")), ["two", "two"]);
    let last = book
        .list(Some("remote/model"))
        .expect("a list")
        .pop()
        .expect("a profile");
    assert_eq!(
        (
            last.profile.profile_id.0.as_str(),
            last.profile.model_id.0.as_str()
        ),
        (NO_TOKENIZER, "remote/model")
    );
    validate("TokenizerProfile", &json!(last.profile)).expect("the contract holds");
}
