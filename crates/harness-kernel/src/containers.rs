//! What this home knows about its containers (D71).

use crate::home::Home;
use harness_protocol::canonical::canonical_sha256;
use serde_json::json;
use std::path::PathBuf;

/// The folder with a record for each container that was started and is not surely gone.
pub fn records(home: &Home) -> PathBuf {
    home.state_dir().join("containers")
}

/// The ID of this home. Every container of its kernel has it as a label, and a kernel removes only those. It is a digest of the place, so it
/// says nothing about the person whose folder that is.
pub fn id(home: &Home) -> String {
    let real = home.root().canonicalize();
    let place = real.unwrap_or_else(|_| home.root().to_path_buf());
    canonical_sha256(&json!(place.to_string_lossy()))[..16].to_owned()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

    use super::*;

    /// Two kernels can use one Docker, and each one removes what has its own label only.
    #[test]
    fn each_home_has_an_id_of_its_own_under_every_name() {
        let folder = tempfile::tempdir().unwrap();
        let one = Home::prepare(&folder.path().join("one")).unwrap();
        let other = Home::prepare(&folder.path().join("other")).unwrap();
        let link = folder.path().join("link");
        std::os::unix::fs::symlink(one.root(), &link).unwrap();
        assert_ne!(id(&one), id(&other));
        assert_eq!(id(&one), id(&Home::prepare(&link).unwrap()));
        assert_eq!(id(&one).len(), 16);
    }
}
