//! A small project in a temporary folder, and short forms of what the graph answers.
#![allow(clippy::unwrap_used, dead_code)]

use harness_codeidx::{Asked, Graph, Hit, Impact, Index, files_of};
use std::fs;
use std::path::Path;

pub struct Project {
    folder: tempfile::TempDir,
    pub index: Index,
}

impl Project {
    pub fn of(files: &[(&str, &str)]) -> Self {
        let mut project = Self {
            folder: tempfile::tempdir().unwrap(),
            index: Index::new(),
        };
        for (path, text) in files {
            project.write(path, text);
        }
        project.update();
        project
    }

    pub fn root(&self) -> &Path {
        self.folder.path()
    }

    pub fn write(&self, path: &str, text: &str) {
        let place = self.root().join(path);
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, text).unwrap();
    }

    pub fn update(&mut self) -> harness_codeidx::Updated {
        let files = files_of(self.folder.path()).unwrap();
        self.index.update(self.folder.path(), &files)
    }

    pub fn impact(&self, name: &str, hops: u8) -> Impact {
        let asked = if name.contains('/') || name.ends_with(".py") {
            Asked::File(name.into())
        } else {
            Asked::Symbol(name.into())
        };
        Graph::of(&self.index)
            .impact(&[asked], hops)
            .unwrap_or_else(|| panic!("{name} is not in the index"))
    }

    /// `path symbol` of each caller of the first step. A guess has a `?`.
    pub fn callers(&self, name: &str) -> Vec<String> {
        short(&self.impact(name, 1).callers)
    }

    pub fn tests(&self, name: &str, hops: u8) -> Vec<String> {
        short(&self.impact(name, hops).tests)
    }
}

pub fn short(hits: &[Hit]) -> Vec<String> {
    let mut all: Vec<String> = hits
        .iter()
        .map(|hit| {
            format!(
                "{} {}{}",
                hit.path,
                hit.symbol,
                if hit.is_sure { "" } else { "?" }
            )
        })
        .map(|text| text.trim().to_owned())
        .collect();
    all.sort();
    all
}
