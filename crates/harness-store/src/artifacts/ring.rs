//! The effective ring of an artifact: what its files can do decides it (plan H3, §6.1).

use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing,
};

/// Extensions of files that run as scripts. A script is at least Ring 2B.
const SCRIPT_EXTENSIONS: &[&str] = &[
    "sh", "bash", "zsh", "py", "rb", "pl", "js", "mjs", "cjs", "ts", "ps1", "command",
];
/// Extensions of host code. New code inside the host is always Ring 1.
const HOST_EXTENSIONS: &[&str] = &[
    "rs", "c", "cc", "cpp", "h", "hpp", "go", "swift", "java", "kt", "zig",
];

/// How strict a ring is: a larger number needs more approval. Declared rings below the effective one
/// are refused, so this order is what decides.
#[must_use]
pub const fn rank(ring: TrustRing) -> u8 {
    match ring {
        TrustRing::Ring2a => 0,
        TrustRing::Ring2b => 1,
        TrustRing::Ring1 => 2,
        TrustRing::Ring0 => 3,
    }
}

/// The stricter of two rings.
#[must_use]
pub const fn stricter(a: TrustRing, b: TrustRing) -> TrustRing {
    if rank(a) >= rank(b) { a } else { b }
}

/// The least ring a kind can have. Kinds that run code or grant rights are at least 2B.
const fn kind_floor(kind: ArtifactKind) -> TrustRing {
    match kind {
        ArtifactKind::CoreCode => TrustRing::Ring1,
        ArtifactKind::Hook
        | ArtifactKind::VerifierScript
        | ArtifactKind::McpPolicy
        | ArtifactKind::CronBlueprint
        | ArtifactKind::GatewayFilter
        | ArtifactKind::TokenizerCodec => TrustRing::Ring2b,
        ArtifactKind::Skill
        | ArtifactKind::TokenizerProfile
        | ArtifactKind::ContextPolicy
        | ArtifactKind::CompactionTemplate
        | ArtifactKind::PromptModule
        | ArtifactKind::SoulModule
        | ArtifactKind::RoutingPolicy => TrustRing::Ring2a,
    }
}

fn extension_of(path: &str) -> Option<String> {
    let name = path.rsplit('/').next()?;
    let (_, extension) = name.rsplit_once('.')?;
    Some(extension.to_ascii_lowercase())
}

/// The least ring one file can have. `has_shebang` is true when its first bytes are `#!`, so a
/// renamed script keeps its ring.
pub(super) fn file_floor(path: &str, executable: bool, has_shebang: bool) -> TrustRing {
    let extension = extension_of(path);
    let is_host = extension
        .as_deref()
        .is_some_and(|ext| HOST_EXTENSIONS.contains(&ext));
    let is_script = executable
        || has_shebang
        || extension
            .as_deref()
            .is_some_and(|ext| SCRIPT_EXTENSIONS.contains(&ext));
    if is_host {
        TrustRing::Ring1
    } else if is_script {
        TrustRing::Ring2b
    } else {
        TrustRing::Ring2a
    }
}

/// The effective ring of a manifest. `shebang_paths` lists the files whose content starts with `#!`
/// (the store reads them while it stages a candidate). The strictest floor wins.
#[must_use]
pub fn effective_ring(manifest: &ArtifactManifest, shebang_paths: &[String]) -> TrustRing {
    manifest
        .files
        .iter()
        .fold(kind_floor(manifest.kind), |ring, file| {
            let shebang = shebang_paths.iter().any(|path| path == &file.path.0);
            stricter(ring, file_floor(&file.path.0, file.executable, shebang))
        })
}
