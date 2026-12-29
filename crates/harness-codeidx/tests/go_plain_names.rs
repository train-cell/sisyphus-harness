//! A name that a plain function of Go uses as an import alias is the name of a package, whatever the name is. A call through it is a sure
//! use of the function of that package, and not a guess by name at every function of the project: the reader must not take a name that
//! it keeps for the receiver of a method for the receiver of nothing.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;

const MODULE: (&str, &str) = ("go.mod", "module example.com/bank\n\ngo 1.26\n");
const RUN: (&str, &str) = ("a/a.go", "package a\n\nfunc Run() {}\n");
const OTHER: (&str, &str) = ("other/other.go", "package other\n\nfunc Run() {}\n");

/// A function that calls `Run` of package `a` through the name `alias` given to it in the import.
fn caller(alias: &str) -> (&'static str, String) {
    let text = format!(
        "package b\n\nimport {alias} \"example.com/bank/a\"\n\nfunc Kappa() {{\n\t{alias}.Run()\n}}\n"
    );
    ("b/b.go", text)
}

#[test]
fn a_call_through_an_import_alias_of_any_name_is_a_sure_use_of_that_package() {
    for alias in ["a", "x"] {
        let (path, text) = caller(alias);
        let project = Project::of(&[MODULE, RUN, OTHER, (path, text.as_str())]);
        let impact = project.impact("a/a.go", 1);
        let sure: Vec<String> = impact
            .callers
            .iter()
            .filter(|hit| hit.is_sure)
            .map(|hit| format!("{} {}", hit.path, hit.symbol))
            .collect();
        assert_eq!(
            sure,
            ["b/b.go Kappa"],
            "an alias called {alias}: {impact:?}"
        );
        // What is not `a.Run` is not a caller of `other.Run`, not even as a guess.
        assert_eq!(
            project.callers("other/other.go"),
            Vec::<String>::new(),
            "an alias called {alias}"
        );
    }
}
