//! The effective ring follows what the files can do, and a lower declared ring is refused.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::{Env, exec_part, manifest_for, part, write_candidate};
use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing,
};
use harness_store::{ErrorCode, effective_ring};

fn with_files(kind: ArtifactKind, files: &[(&str, bool)]) -> ArtifactManifest {
    let parts: Vec<common::Part<'_>> = files
        .iter()
        .map(|(path, executable)| {
            if *executable {
                exec_part(path, b"x")
            } else {
                part(path, b"x")
            }
        })
        .collect();
    let files: Vec<_> = parts
        .iter()
        .map(
            |p| harness_protocol::contracts_generated::artifact_generated::ArtifactFile {
                path: harness_protocol::contracts_generated::rpc_generated::RelPath(
                    p.path.to_string(),
                ),
                sha256: harness_protocol::contracts_generated::rpc_generated::Sha256(
                    common::sha256_hex(p.bytes),
                ),
                bytes: 1,
                executable: p.executable,
            },
        )
        .collect();
    manifest_for("ring-test", kind, TrustRing::Ring2a, None, &files)
}

#[test]
fn effective_ring_follows_what_the_files_can_do() {
    let text_skill = with_files(ArtifactKind::Skill, &[("SKILL.md", false)]);
    assert_eq!(
        effective_ring(&text_skill, &[]),
        TrustRing::Ring2a,
        "text is 2A"
    );

    let executable = with_files(ArtifactKind::Skill, &[("SKILL.md", false), ("tool", true)]);
    assert_eq!(
        effective_ring(&executable, &[]),
        TrustRing::Ring2b,
        "an executable file is 2B"
    );

    let script = with_files(ArtifactKind::Skill, &[("setup.sh", false)]);
    assert_eq!(
        effective_ring(&script, &[]),
        TrustRing::Ring2b,
        "a script by its extension is 2B"
    );

    let renamed = with_files(ArtifactKind::Skill, &[("notes.txt", false)]);
    assert_eq!(
        effective_ring(&renamed, &[]),
        TrustRing::Ring2a,
        "without a shebang it is text"
    );
    assert_eq!(
        effective_ring(&renamed, &["notes.txt".to_string()]),
        TrustRing::Ring2b,
        "a renamed script with a shebang keeps its ring"
    );

    let hook = with_files(ArtifactKind::Hook, &[("hook.md", false)]);
    assert_eq!(
        effective_ring(&hook, &[]),
        TrustRing::Ring2b,
        "a hook is a command: 2B"
    );
    let policy = with_files(ArtifactKind::McpPolicy, &[("policy.json", false)]);
    assert_eq!(
        effective_ring(&policy, &[]),
        TrustRing::Ring2b,
        "a permission is 2B"
    );

    let host = with_files(ArtifactKind::CoreCode, &[("lib.rs", false)]);
    assert_eq!(
        effective_ring(&host, &[]),
        TrustRing::Ring1,
        "host code is Ring 1"
    );
    let rust_in_skill = with_files(ArtifactKind::Skill, &[("helper.rs", false)]);
    assert_eq!(
        effective_ring(&rust_in_skill, &[]),
        TrustRing::Ring1,
        "new host code is Ring 1 wherever it sits"
    );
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
