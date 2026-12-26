//! The effective ring follows what the files can do, and a lower declared ring is refused.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{Env, exec_part, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{ArtifactKind, TrustRing};
use harness_store::ErrorCode;
use serde_json::Value;

/// The table that the kit for plugins has to pass too (`packages/organ-sdk/test/ring-table.test.ts`).
const TABLE: &str = include_str!("../../../evals/contracts/rings.json");

/// From the one that needs the least approval to the one that needs the most.
const RINGS: [TrustRing; 3] = [TrustRing::Ring2a, TrustRing::Ring2b, TrustRing::Ring1];

fn bytes_of(file: &Value) -> Vec<u8> {
    if let Some(text) = file["text"].as_str() {
        return text.as_bytes().to_vec();
    }
    let hex = file["hex"].as_str().unwrap();
    let digits: Vec<u8> = hex
        .bytes()
        .map(|digit| u8::try_from((digit as char).to_digit(16).unwrap()).unwrap())
        .collect();
    digits.chunks(2).map(|two| two[0] * 16 + two[1]).collect()
}

/// The store takes a part with its ring and with every stricter one, and with no lower one.
#[test]
fn the_least_ring_of_every_part_of_the_table_is_the_one_that_stands_there() {
    let env = Env::new();
    let table: Value = serde_json::from_str(TABLE).unwrap();
    let cases = table["cases"].as_array().unwrap();
    assert!(cases.len() >= 37, "{} cases", cases.len());
    for (number, case) in cases.iter().enumerate() {
        let name = case["name"].as_str().unwrap();
        let kind: ArtifactKind = serde_json::from_value(case["artifact_kind"].clone()).unwrap();
        let least: TrustRing = serde_json::from_value(case["ring"].clone()).unwrap();
        let files: Vec<(&str, Vec<u8>, bool)> = case["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| {
                (
                    file["path"].as_str().unwrap(),
                    bytes_of(file),
                    file["executable"] == true,
                )
            })
            .collect();
        let parts: Vec<_> = files
            .iter()
            .map(|(path, bytes, executable)| {
                if *executable {
                    exec_part(path, bytes)
                } else {
                    part(path, bytes)
                }
            })
            .collect();
        let first = RINGS.iter().position(|ring| *ring == least).unwrap();
        for (at, ring) in RINGS.into_iter().enumerate() {
            let id = format!("part-{number}-{at}");
            let folder = env.scratch(&id);
            let manifest = write_candidate(&folder, &id, kind, ring, None, &parts);
            let staged = env.store().artifacts.stage(&folder, &manifest);
            if at >= first {
                assert_eq!(staged.expect(name), manifest.sha256.0, "{name} as {ring:?}");
            } else {
                let refused = staged.expect_err(name).code();
                assert_eq!(refused, ErrorCode::RingTooLow, "{name} as {ring:?}");
            }
        }
    }
}

/// A part that judges, filters or translates something runs, also when every file of it is a text. The kit for plugins has no such kinds, apart
/// from the hook, the toolpack and the automation, so the table says nothing about them.
#[test]
fn a_kind_that_runs_is_never_data_whatever_its_files_are_called() {
    let env = Env::new();
    let kinds = [
        ArtifactKind::VerifierScript,
        ArtifactKind::GatewayFilter,
        ArtifactKind::TokenizerCodec,
        ArtifactKind::Hook,
        ArtifactKind::McpPolicy,
        ArtifactKind::CronBlueprint,
    ];
    for (number, kind) in kinds.into_iter().enumerate() {
        for (at, path) in ["check.md", "check.json"].into_iter().enumerate() {
            let stage = |ring| {
                let id = format!("runs-{number}-{at}");
                let folder = env.scratch(&format!("{id}-{ring:?}"));
                let files = [part(path, b"{}")];
                let manifest = write_candidate(&folder, &id, kind, ring, None, &files);
                env.store().artifacts.stage(&folder, &manifest)
            };
            let refused = stage(TrustRing::Ring2a).unwrap_err().code();
            assert_eq!(refused, ErrorCode::RingTooLow, "{kind:?} with {path}");
            stage(TrustRing::Ring2b).unwrap();
        }
    }
}

/// Its command would start with the first person who puts the file where hooks lie, whatever the part calls itself.
#[test]
fn the_manifest_of_a_hook_is_a_program_in_every_kind_of_part() {
    let env = Env::new();
    let kinds = [
        ArtifactKind::Skill,
        ArtifactKind::PromptModule,
        ArtifactKind::ContextPolicy,
    ];
    for (number, kind) in kinds.into_iter().enumerate() {
        for (path, is_hook) in [
            ("hook.json", true),
            ("a/HOOK.json", true),
            ("hooks.json", false),
        ] {
            let id = format!("hidden-{number}-{}", path.len());
            let folder = env.scratch(&id);
            let files = [
                part("a.md", b"# x\n"),
                part(path, b"{\"command\":[\"node\"]}"),
            ];
            let manifest = write_candidate(&folder, &id, kind, TrustRing::Ring2a, None, &files);
            let staged = env.store().artifacts.stage(&folder, &manifest);
            let code = staged.map_err(|error| error.code()).err();
            assert_eq!(
                code,
                is_hook.then_some(ErrorCode::RingTooLow),
                "{path} in {kind:?}"
            );
        }
    }
}

#[test]
fn declared_ring_below_effective_is_refused() {
    let env = Env::new();
    let scratch = env.scratch("ring-low");
    let low = write_candidate(
        &scratch,
        "ring-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[exec_part("run.sh", b"#!/bin/sh\n")],
    );
    let refused = env
        .store()
        .artifacts
        .stage(&scratch, &low)
        .expect_err("2A declared for an executable");
    assert_eq!(refused.code(), ErrorCode::RingTooLow);
    assert!(
        env.store()
            .artifacts
            .versions("ring-tool")
            .expect("versions")
            .is_empty(),
        "nothing is written"
    );

    let renamed_scratch = env.scratch("ring-renamed");
    let renamed = write_candidate(
        &renamed_scratch,
        "ring-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2a,
        None,
        &[part("notes.txt", b"#!/bin/sh\necho renamed\n")],
    );
    let refused = env
        .store()
        .artifacts
        .stage(&renamed_scratch, &renamed)
        .expect_err("renamed script");
    assert_eq!(refused.code(), ErrorCode::RingTooLow);

    let host_scratch = env.scratch("ring-host");
    let host = write_candidate(
        &host_scratch,
        "ring-tool",
        ArtifactKind::CoreCode,
        TrustRing::Ring2b,
        None,
        &[part("lib.rs", b"pub fn host() {}")],
    );
    let refused = env
        .store()
        .artifacts
        .stage(&host_scratch, &host)
        .expect_err("core code declared 2B");
    assert_eq!(refused.code(), ErrorCode::RingTooLow);

    let ok_scratch = env.scratch("ring-ok");
    let ok = write_candidate(
        &ok_scratch,
        "ring-tool",
        ArtifactKind::Skill,
        TrustRing::Ring2b,
        None,
        &[exec_part("run.sh", b"#!/bin/sh\n")],
    );
    env.store()
        .artifacts
        .stage(&ok_scratch, &ok)
        .expect("declared 2B is enough for a script");
}
