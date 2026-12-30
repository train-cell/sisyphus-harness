//! Names inside an artifact, compared in NFC in every script: NFC and NFD of one name are one file,
//! and names that differ only by case or by normalization are refused.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;

use common::{Env, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;
use harness_store::artifacts::StagedState;
use harness_store::names;

/// "Αρχείο.txt" with the accented iota composed (NFC).
const NFC_NAME: &str = "\u{0391}\u{03C1}\u{03C7}\u{03B5}\u{03AF}\u{03BF}.txt";
/// The same name with the iota and its accent apart (NFD), as some file systems return it.
const NFD_NAME: &str = "\u{0391}\u{03C1}\u{03C7}\u{03B5}\u{03B9}\u{0301}\u{03BF}.txt";

#[test]
fn greek_names_in_nfc_and_nfd_are_one_file() {
    assert_eq!(names::nfc(NFD_NAME), NFC_NAME);
    assert_eq!(names::nfc(NFC_NAME), NFC_NAME);
    assert!(names::is_nfc(NFC_NAME));
    assert!(!names::is_nfc(NFD_NAME));

    let env = Env::new();
    // The manifest lists the NFC name. The file system hands the name back decomposed (NFD).
    let scratch = env.scratch("greek-nfd");
    let manifest = write_candidate(
        &scratch,
        "greek-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part(NFC_NAME, "Γεια σου".as_bytes())],
    );
    fs::rename(scratch.join(NFC_NAME), scratch.join(NFD_NAME))
        .expect("the file has the NFD name on disk");
    let digest = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("NFD name stages");
    assert_eq!(
        env.store()
            .artifacts
            .read_file("greek-tool", &digest, NFC_NAME)
            .expect("read by NFC"),
        "Γεια σου".as_bytes()
    );
    assert_eq!(
        env.store()
            .artifacts
            .read_file("greek-tool", &digest, NFD_NAME)
            .expect("read by NFD"),
        "Γεια σου".as_bytes()
    );

    let other = env.scratch("greek-nfc");
    let manifest_nfc = write_candidate(
        &other,
        "greek-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part(NFC_NAME, "Γεια σου".as_bytes())],
    );
    let again = env
        .store()
        .artifacts
        .stage(&other, &manifest_nfc)
        .expect("NFC name stages");
    assert_eq!(
        again, digest,
        "the same content and name in either form is one version"
    );
    assert_eq!(
        env.store()
            .artifacts
            .versions("greek-tool")
            .expect("versions")
            .len(),
        1
    );
}

#[test]
fn greek_names_that_differ_only_by_case_are_one_name() {
    let upper = "\u{0391}\u{0392}.md";
    let lower = "\u{03B1}\u{03B2}.md";
    assert_eq!(names::fold_key(upper), names::fold_key(lower));
    // The final sigma and the medial sigma are one letter for this purpose.
    assert_eq!(names::fold_key("ΟΔΟΣ"), names::fold_key("οδος"));
    let refused =
        names::check_distinct(&[upper.to_string(), lower.to_string()]).expect_err("same name");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
}

#[test]
fn a_decomposed_name_is_compared_in_nfc() {
    // e followed by a combining acute accent: the composed letter is the same name (NFC).
    let normal = names::nfc("cafe\u{0301}.txt");
    assert_eq!(normal, "caf\u{00E9}.txt");
}

#[test]
fn nfd_names_of_latin_greek_and_cyrillic_stage_and_read_either_way() {
    let pairs = [
        ("caf\u{00E9}.txt", "cafe\u{0301}.txt"),
        ("\u{03AE}.md", "\u{03B7}\u{0301}.md"),
        ("\u{0439}.txt", "\u{0438}\u{0306}.txt"),
    ];
    let env = Env::new();
    let scratch = env.scratch("names-nfd");
    let listed: Vec<common::Part<'_>> = pairs.iter().map(|(nfc, _)| part(nfc, b"bytes")).collect();
    let manifest = write_candidate(
        &scratch,
        "names-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &listed,
    );
    // The file system hands each name back decomposed (NFD). The manifest lists the NFC form.
    for (nfc, nfd) in pairs {
        fs::rename(scratch.join(nfc), scratch.join(nfd))
            .expect("the file has the NFD name on disk");
    }
    let digest = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("NFD names stage");
    for (nfc, nfd) in pairs {
        assert_eq!(
            env.store()
                .artifacts
                .read_file("names-tool", &digest, nfc)
                .expect("read by NFC"),
            b"bytes"
        );
        assert_eq!(
            env.store()
                .artifacts
                .read_file("names-tool", &digest, nfd)
                .expect("read by NFD"),
            b"bytes"
        );
    }
}

#[test]
fn names_that_differ_only_by_normalization_are_one_name() {
    let composed = "caf\u{00E9}.txt".to_string();
    let decomposed = "cafe\u{0301}.txt".to_string();
    let refused = names::check_distinct(&[composed, decomposed]).expect_err("the same name");
    assert_eq!(refused.code(), ErrorCode::ArtifactPath);
}

#[test]
fn case_twins_of_any_script_are_one_name() {
    let twins = [
        ("\u{00C4}rger.md", "\u{00E4}rger.md"),
        (
            "\u{041F}\u{0440}\u{0438}\u{0432}\u{0435}\u{0442}.txt",
            "\u{043F}\u{0440}\u{0438}\u{0432}\u{0435}\u{0442}.txt",
        ),
    ];
    for (upper, lower) in twins {
        let refused = names::check_distinct(&[upper.to_string(), lower.to_string()])
            .expect_err("case twins are one name");
        assert_eq!(
            refused.code(),
            ErrorCode::ArtifactPath,
            "{upper} and {lower}"
        );
    }
}

#[test]
fn letters_that_a_mac_disk_takes_for_one_are_one_name() {
    for (one, two) in [
        ("\u{17f}.md", "s.md"),
        ("stra\u{df}e.md", "STRASSE.md"),
        ("\u{1e9e}.md", "\u{df}.md"),
        (
            "\u{3c3}\u{3af}\u{3c3}\u{3c5}\u{3c6}\u{3bf}\u{3c2}",
            "\u{3a3}\u{38a}\u{3a3}\u{3a5}\u{3a6}\u{39f}\u{3a3}",
        ),
        ("\u{212a}.md", "k.md"),
        ("\u{130}.md", "i\u{307}.md"),
        ("\u{fb01}n.md", "fin.md"),
        ("\u{3bc}.md", "\u{b5}.md"),
        ("\u{1fb3}.md", "\u{3b1}\u{3b9}.md"),
        ("\u{e9}.md", "E\u{301}.md"),
    ] {
        let names = [format!("a/{one}"), format!("a/{two}")];
        let refused = names::check_distinct(&names).expect_err(one);
        assert_eq!(refused.code(), ErrorCode::ArtifactPath, "{one} {two}");
    }
    // It keeps these apart, and so does the store.
    let apart = [
        "i.md",
        "\u{131}.md",
        "\u{130}.md",
        "s.md",
        "ss.md",
        "\u{b2}.md",
        "2.md",
    ];
    names::check_distinct(&apart.map(str::to_owned)).expect("seven names");
    // A name without such letters has the key that it always had: the file of its lock is named after it.
    let key = names::fold_key("\u{391}\u{3c1}\u{3c7}\u{3b5}\u{3b9}\u{301}\u{3bf} CAF\u{c9}.TXT");
    let small = "\u{3b1}\u{3c1}\u{3c7}\u{3b5}\u{3af}\u{3bf} caf\u{e9}.txt";
    assert_eq!(key, small);
}

/// Asks the disk itself about each letter with another spelling: two names are one file there exactly when they have one key.
#[cfg(target_os = "macos")]
#[test]
fn two_names_have_one_key_exactly_when_they_are_one_file() {
    use unicode_normalization::UnicodeNormalization;

    let folder = tempfile::tempdir().unwrap();
    let place = |name: &str| folder.path().join(name);
    let (mut wrong, mut same) = (Vec::new(), 0);
    // Behind the last one there is no letter with two spellings.
    for letter in ('\u{80}'..='\u{2fa1f}').map(String::from) {
        let (capital, small) = (letter.to_uppercase(), letter.to_lowercase());
        let mut others = vec![
            capital.to_lowercase(),
            small.to_uppercase(),
            names::fold_key(&letter),
        ];
        others.extend([
            letter.nfd().collect(),
            letter.nfkc().collect(),
            letter.nfkd().collect(),
        ]);
        others.extend([capital, small]);
        others.sort();
        others.dedup();
        others.retain(|other| *other != letter && !other.contains('/'));
        // This disk refuses a number that is no letter yet.
        let name = format!("\u{3b1}{letter}b");
        if others.is_empty() || fs::write(place(&name), "").is_err() {
            continue;
        }
        for other in others.iter().map(|other| format!("\u{3b1}{other}b")) {
            let is_one_file = fs::symlink_metadata(place(&other)).is_ok();
            same += usize::from(is_one_file);
            let is_one_key = names::fold_key(&other) == names::fold_key(&name);
            // The disk makes no file for a letter that is newer than itself, so it keeps no two of them apart.
            let is_other_file = || fs::write(place(&other), "").is_ok();
            if is_one_file != is_one_key && (is_one_file || is_other_file()) {
                wrong.push(format!(
                    "{} {}",
                    name.escape_unicode(),
                    other.escape_unicode()
                ));
            }
        }
        fs::remove_file(place(&name)).unwrap();
    }
    assert!(same > 10_000, "the disk took only {same} for the same");
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The key of a name is written nowhere in the store. A version that was staged when the key did not fold these letters has the same digest, and
/// it is whole and readable as before.
#[test]
fn a_version_from_before_these_letters_were_folded_is_the_same_one() {
    let names = [
        "stra\u{df}e.md",
        "\u{17f}.md",
        "\u{fb01}n.md",
        "\u{3a3}\u{3ac}\u{3c2}.md",
    ];
    let mut env = Env::new();
    let scratch = env.scratch("old-letters");
    let listed: Vec<common::Part<'_>> = names.iter().map(|name| part(name, b"bytes")).collect();
    let (kind, ring) = (ArtifactKind::Skill, TrustRing::Ring2a);
    let manifest = write_candidate(&scratch, "old-letters", kind, ring, None, &listed);
    let digest = env
        .store()
        .artifacts
        .stage(&scratch, &manifest)
        .expect("stages");
    // Taken from the program as it was before.
    assert!(digest.starts_with("dfa36879dcb34cd2"), "{digest}");
    env.reopen();
    let artifacts = &env.store().artifacts;
    let state = artifacts
        .staged_state("old-letters", &digest)
        .expect("a state");
    assert_eq!(state, StagedState::Complete);
    for name in names {
        let read = artifacts.read_file("old-letters", &digest, name);
        assert_eq!(read.expect("the file"), b"bytes", "{name}");
    }
}
