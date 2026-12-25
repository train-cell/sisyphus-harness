//! The parts that come with the program: they are in use as long as the store has no version of them.

use harness_protocol::contracts_generated::artifact_generated::ArtifactKind;
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// The files of a part, by its name and its kind, from the folder of an installation. Nothing when the program has none of this name.
pub fn files_of(
    root: &Path,
    id: &str,
    kind: ArtifactKind,
) -> io::Result<BTreeMap<String, Vec<u8>>> {
    let folder = root.join("defaults");
    let mut found = BTreeMap::new();
    match (kind, id.strip_prefix("skill.")) {
        (ArtifactKind::ContextPolicy, _) => {
            let name = "compaction.json";
            let bytes = std::fs::read(folder.join("policies").join(name))?;
            found.insert(name.to_owned(), bytes);
        }
        // The kernel gives no artifact a name with a path in it.
        (ArtifactKind::Skill, Some(name)) => {
            collect(&folder.join("skills").join(name), "", &mut found)?
        }
        _ => {}
    }
    Ok(found)
}

fn collect(folder: &Path, before: &str, found: &mut BTreeMap<String, Vec<u8>>) -> io::Result<()> {
    let entries = match std::fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound && before.is_empty() => return Ok(()),
        entries => entries?,
    };
    for entry in entries {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        let path = format!("{before}{name}");
        if entry.file_type()?.is_dir() {
            collect(&entry.path(), &format!("{path}/"), found)?;
        } else {
            found.insert(path, std::fs::read(entry.path())?);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(id: &str, kind: ArtifactKind) -> Vec<String> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        files_of(&root, id, kind).unwrap().into_keys().collect()
    }

    #[test]
    fn a_part_that_comes_with_the_program_has_its_files() {
        assert_eq!(
            names("context.for-any", ArtifactKind::ContextPolicy),
            ["compaction.json"]
        );
        assert!(names("skill.fix-failing-test", ArtifactKind::Skill).contains(&"SKILL.md".into()));
        assert_eq!(names("skill.of-somebody", ArtifactKind::Skill), [""; 0]);
        assert_eq!(names("rule.greek", ArtifactKind::PromptModule), [""; 0]);
    }
}
