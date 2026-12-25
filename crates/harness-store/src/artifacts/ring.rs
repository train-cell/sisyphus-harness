//! The effective ring of an artifact: what its files can do decides it (plan H3, §6.1). Ring 2A is a list of what is allowed and not of
//! what is forbidden (decision D44): text in one of a few forms that the harness reads as data. Of everything else nobody can say what it
//! does. The kit for plugins has the same rule, and `evals/contracts/rings.json` is the table of cases that both have to pass.

use harness_protocol::contracts_generated::artifact_generated::{
    ArtifactKind, ArtifactManifest, TrustRing,
};
use std::io::{self, Read};

/// The only endings of a file of Ring 2A.
const DATA_EXTENSIONS: &[&str] = &["md", "json", "toml", "yaml", "yml", "txt"];
/// Files without an ending that every imported part has to bring along. Nobody starts them, and they are text.
const LEGAL_NAMES: &[&str] = &["LICENSE", "NOTICE"];
/// The manifest of a hook names a command that the harness starts at an event. So it counts as a program in every kind of part, and also
/// in capital letters, because the disk of a Mac does not tell them apart.
const HOOK_FILE: &str = "hook.json";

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

fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn extension_of(path: &str) -> Option<String> {
    let (_, extension) = name_of(path).rsplit_once('.')?;
    Some(extension.to_ascii_lowercase())
}

/// Whether the bytes are plain text: UTF-8 without a zero byte that does not begin with `#!`. So a renamed script, a script in another
/// encoding, a built program and an archive keep their ring under every name.
pub(super) fn is_plain(mut file: impl Read) -> io::Result<bool> {
    const PART: u64 = 64 * 1024;
    let mut text = Vec::new();
    let mut is_first = true;
    loop {
        let read = file.by_ref().take(PART).read_to_end(&mut text)?;
        if (is_first && text.starts_with(b"#!")) || text.contains(&0) {
            return Ok(false);
        }
        is_first = false;
        match std::str::from_utf8(&text) {
            Ok(_) => text.clear(),
            // A letter can lie in two parts.
            Err(cut) if cut.error_len().is_none() && read > 0 => {
                text.drain(..cut.valid_up_to());
            }
            Err(_) => return Ok(false),
        }
        if read == 0 {
            return Ok(true);
        }
    }
}

/// Whether a file is a program, as far as its name and its bytes say so.
pub(super) fn is_program(path: &str, executable: bool, has_shebang: bool) -> bool {
    let extension = extension_of(path);
    let is_one_of = |list: &[&str]| {
        extension
            .as_deref()
            .is_some_and(|extension| list.contains(&extension))
    };
    executable || has_shebang || is_one_of(SCRIPT_EXTENSIONS) || is_one_of(HOST_EXTENSIONS)
}

/// The least ring one file can have.
fn file_floor(path: &str, executable: bool, is_plain: bool) -> TrustRing {
    let extension = extension_of(path);
    let extension = extension.as_deref().unwrap_or_default();
    let is_data = (DATA_EXTENSIONS.contains(&extension)
        && !name_of(path).eq_ignore_ascii_case(HOOK_FILE))
        || LEGAL_NAMES.contains(&name_of(path));
    if HOST_EXTENSIONS.contains(&extension) {
        TrustRing::Ring1
    } else if is_data && is_plain && !executable {
        TrustRing::Ring2a
    } else {
        TrustRing::Ring2b
    }
}

/// The effective ring of a manifest. `not_plain` lists the files whose bytes are no plain text (the store reads them while it stages a
/// candidate). The strictest floor wins.
#[must_use]
pub fn effective_ring(manifest: &ArtifactManifest, not_plain: &[String]) -> TrustRing {
    manifest
        .files
        .iter()
        .fold(kind_floor(manifest.kind), |ring, file| {
            let is_plain = !not_plain.iter().any(|path| path == &file.path.0);
            stricter(ring, file_floor(&file.path.0, file.executable, is_plain))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gives a few bytes with each read, as a slow disk can.
    struct Slow<'a>(&'a [u8]);

    impl Read for Slow<'_> {
        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            let (now, rest) = self.0.split_at(self.0.len().min(into.len()).min(7));
            into[..now.len()].copy_from_slice(now);
            self.0 = rest;
            Ok(now.len())
        }
    }

    #[test]
    fn the_bytes_of_a_file_say_whether_it_is_plain_text() {
        let part = 64 * 1024;
        // One letter of two bytes lies in two parts.
        let long = format!("{}{}", "a".repeat(part - 1), "ώ".repeat(part));
        for text in ["", "a", "Κράτα το έργο.\n", " #!/bin/sh\n", &long] {
            assert!(is_plain(text.as_bytes()).unwrap(), "{}", text.len());
            assert!(is_plain(Slow(text.as_bytes())).unwrap(), "{}", text.len());
        }
        let late_zero = format!("{long}\0").into_bytes();
        let cut_letter = [long.as_bytes(), &[0xce]].concat();
        let cut_before_a_letter = [&"a".repeat(part - 1).into_bytes()[..], &[0xce], b"a"].concat();
        for bytes in [
            b"#!/bin/sh\n".as_slice(),
            b"#!",
            b"a\0",
            &[0xff, 0xfe, 0x61, 0x00],
            &[0xce],
            &late_zero,
            &cut_letter,
            &cut_before_a_letter,
        ] {
            assert!(!is_plain(bytes).unwrap(), "{} bytes", bytes.len());
            assert!(!is_plain(Slow(bytes)).unwrap(), "{} bytes", bytes.len());
        }
    }
}
