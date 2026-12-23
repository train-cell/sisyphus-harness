//! Names inside an artifact, compared in NFC in every script: NFC and NFD of one name are one file,
//! and names that differ only by case or by normalization are refused.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;

use common::{Env, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;
use harness_store::names;

/// "Αρχείο.txt" with the accented iota composed (NFC).
const NFC_NAME: &str = "\u{0391}\u{03C1}\u{03C7}\u{03B5}\u{03AF}\u{03BF}.txt";
/// The same name with the iota and its accent apart (NFD), as some file systems return it.
const NFD_NAME: &str = "\u{0391}\u{03C1}\u{03C7}\u{03B5}\u{03B9}\u{0301}\u{03BF}.txt";

#[test]
fn greek_names_in_nfc_and_nfd_are_one_file() {
    assert_eq!(names::nfc(NFD_NAME).expect("normal form"), NFC_NAME);
    assert_eq!(names::nfc(NFC_NAME).expect("already normal"), NFC_NAME);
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
    let normal = names::nfc("cafe\u{0301}.txt").expect("a name in NFD is accepted");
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
