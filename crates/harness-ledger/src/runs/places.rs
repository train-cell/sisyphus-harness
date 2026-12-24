//! The places that a run may change, compared by their names. A disk can hold `A` and `a` for one name, and a letter can be written in two
//! ways, so every spelling of a place is the same one here. No link is followed: the permissions change nothing behind one.

use super::folder::Folder;
use harness_protocol::contracts_generated::run_generated::{RunMode, TaskContract};
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

/// One place, as the contract has it and by its parts.
pub(super) struct Place {
    pub text: String,
    /// In the project. In every copy of the project it is the same place, because the copies come together in the end.
    parts: Vec<String>,
    /// On the disk. A copy can lie in the folder of another run.
    on_disk: Vec<String>,
}

/// What the run may change. A `plan` changes nothing.
pub(super) fn places_of(contract: &TaskContract, folder: Option<&Folder>) -> Vec<Place> {
    if contract.mode == RunMode::Plan {
        return Vec::new();
    }
    let root = folder.map_or(contract.project.root.as_str(), |folder| &folder.path);
    let root: Vec<String> = parts_of(root).collect();
    let place = |text: &str| {
        let parts: Vec<String> = parts_of(text).collect();
        Place {
            text: text.to_owned(),
            on_disk: root.iter().chain(&parts).cloned().collect(),
            parts,
        }
    };
    let scope = contract.editable_scope.iter();
    scope.map(|one| place(&one.0)).collect()
}

fn parts_of(place: &str) -> impl Iterator<Item = String> {
    let names = place.split('/');
    names
        .filter(|name| !name.is_empty() && *name != ".")
        .map(folded)
}

/// Down and up again: some letters have two small forms, like the sigma at the end of a word, and only one large one.
fn folded(name: &str) -> String {
    let small: String = name.nfd().collect::<String>().to_lowercase();
    small.to_uppercase().nfc().collect()
}

/// The places of one run, to be compared with those of others. However many there are, one look goes only along the names of one place.
pub(super) struct Places {
    in_project: Tree,
    on_disk: Tree,
}

impl Places {
    pub fn new(places: &[Place]) -> Self {
        let (mut in_project, mut on_disk) = (Tree::default(), Tree::default());
        for place in places {
            in_project.add(&place.parts);
            on_disk.add(&place.on_disk);
        }
        Self {
            in_project,
            on_disk,
        }
    }

    /// True when this place of the project is one of them or lies in one.
    pub fn hold(&self, place: &Place) -> bool {
        self.in_project.holds(&place.parts)
    }

    /// True when somebody else in this place would change what they change: in the project, whose copies come together, or on the disk.
    pub fn meet(&self, place: &Place) -> bool {
        self.in_project.meets(&place.parts) || self.meet_on_disk(place)
    }

    pub fn meet_on_disk(&self, place: &Place) -> bool {
        self.on_disk.meets(&place.on_disk)
    }
}

/// Places by their names from the outside to the inside.
#[derive(Default)]
struct Tree {
    is_place: bool,
    below: HashMap<String, Tree>,
}

impl Tree {
    fn add(&mut self, parts: &[String]) {
        let mut at = self;
        for part in parts {
            at = at.below.entry(part.clone()).or_default();
        }
        at.is_place = true;
    }

    /// Goes along the names up to the first place, or to the end of them.
    fn along(&self, parts: &[String]) -> Option<&Self> {
        let mut at = self;
        for part in parts {
            if at.is_place {
                break;
            }
            at = at.below.get(part)?;
        }
        Some(at)
    }

    fn holds(&self, parts: &[String]) -> bool {
        self.along(parts).is_some_and(|at| at.is_place)
    }

    fn meets(&self, parts: &[String]) -> bool {
        // Whatever stands below a name is a place or leads to one.
        self.along(parts)
            .is_some_and(|at| at.is_place || !at.below.is_empty())
    }
}
