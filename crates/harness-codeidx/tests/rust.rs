//! Callers and tests in Rust workspaces.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::GapKind;

fn bank() -> Project {
    Project::of(&[
        ("Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
        (
            "crates/bank-core/Cargo.toml",
            "[package]\nname = \"bank-core\"\nversion = \"0.1.0\"\n",
        ),
        (
            "crates/bank-core/src/lib.rs",
            "pub mod money;\nmod ledger;\npub use ledger::{write, Ledger as Book};\n\n#[macro_export]\nmacro_rules! euro { ($x:expr) => { $crate::money::Euro::new($x) }; }\n",
        ),
        (
            "crates/bank-core/src/money.rs",
            "pub struct Euro(i64);\n\nimpl Euro {\n    pub fn new(cents: i64) -> Self { Self(Self::checked(cents)) }\n    fn checked(cents: i64) -> i64 { cents }\n    pub fn cents(&self) -> i64 { self.0 }\n}\n\npub const ΦΠΑ: i64 = 24;\n",
        ),
        (
            "crates/bank-core/src/ledger/mod.rs",
            "mod rows;\nuse crate::money::{self, Euro, ΦΠΑ};\nuse self::rows::*;\n\npub struct Ledger;\n\nimpl Ledger {\n    pub fn add(&self, much: &Euro) -> i64 { row(much.cents() * ΦΠΑ) }\n}\n\npub fn write() -> i64 { Ledger.add(&money::Euro::new(1)) }\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    #[test]\n    fn it_writes() { assert_eq!(write(), 0); }\n}\n",
        ),
        (
            "crates/bank-core/src/ledger/rows.rs",
            "pub(super) fn row(x: i64) -> i64 { super::super::money::Euro::new(x).cents() }\n",
        ),
        (
            "crates/bank/Cargo.toml",
            "[package]\nname = \"bank\"\n\n[dependencies]\nbank-core = \"0.1\"\n",
        ),
        (
            "crates/bank/src/main.rs",
            "use bank_core::{Book, money::Euro};\n\nfn main() {\n    let book = Book;\n    println!(\"{}\", book.add(&Euro::new(5)));\n    bank_core::write();\n}\n",
        ),
        (
            "crates/bank-core/tests/money.rs",
            "mod common;\nuse bank_core::money;\nuse common::five;\n\n#[test]\nfn five_cents() { assert!(five().cents() == 5 && money::Euro::new(5).cents() == 5); }\n",
        ),
        (
            "crates/bank-core/tests/common/mod.rs",
            "use bank_core::euro;\nuse bank_core::money::Euro;\npub fn five() -> Euro { euro!(5) }\n",
        ),
    ])
}

#[test]
fn callers_are_found_through_modules_crates_and_other_names() {
    let bank = bank();
    let core = "crates/bank-core/src";
    assert_eq!(
        bank.callers("row"),
        [format!("{core}/ledger/mod.rs Ledger.add")]
    );
    assert_eq!(bank.callers("write"), ["crates/bank/src/main.rs main"]);
    assert_eq!(
        bank.callers("ΦΠΑ"),
        [format!("{core}/ledger/mod.rs Ledger.add")]
    );
    assert_eq!(
        bank.callers("Euro::checked"),
        [format!("{core}/money.rs Euro.new")]
    );
    assert_eq!(
        bank.callers("Euro.new"),
        [
            format!("{core}/ledger/mod.rs write"),
            format!("{core}/ledger/rows.rs row"),
            // The body of the macro makes one.
            format!("{core}/lib.rs euro"),
            "crates/bank/src/main.rs main".to_owned(),
        ]
    );
    assert_eq!(
        bank.callers("Ledger.add"),
        [
            format!("{core}/ledger/mod.rs write"),
            "crates/bank/src/main.rs main?".to_owned(),
        ]
    );
}

#[test]
fn tests_inside_and_outside_of_the_crate_are_found() {
    let bank = bank();
    assert_eq!(
        bank.tests("write", 1),
        ["crates/bank-core/src/ledger/mod.rs tests.it_writes"]
    );
    assert_eq!(
        bank.tests("Euro::new", 2),
        [
            "crates/bank-core/src/ledger/mod.rs tests.it_writes",
            "crates/bank-core/tests/common/mod.rs five",
            "crates/bank-core/tests/money.rs five_cents"
        ]
    );
    assert_eq!(
        bank.tests("five", 1),
        ["crates/bank-core/tests/money.rs five_cents"]
    );
    assert_eq!(
        bank.tests("euro", 1),
        ["crates/bank-core/tests/common/mod.rs five"]
    );
}

#[test]
fn each_method_of_a_trait_from_outside_can_be_used_without_its_name() {
    let project = Project::of(&[(
        "src/lib.rs",
        "pub struct Row;\nimpl Iterator for Row {\n    type Item = u8;\n    fn next(&mut self) -> Option<u8> { None }\n    fn size_hint(&self) -> (usize, Option<usize>) { (0, None) }\n    fn count(self) -> usize { 0 }\n}\n",
    )]);
    for name in ["Row.next", "Row.size_hint", "Row.count"] {
        let gaps = project.impact(name, 1).gaps;
        let is_open = gaps.iter().any(|gap| gap.kind == GapKind::ImplicitUse);
        assert!(is_open, "{name}: {gaps:?}");
    }
}

/// The same crate twice, as it is after somebody has copied a folder.
const COPIES: [(&str, &str); 6] = [
    ("now/Cargo.toml", "[package]\nname = \"shop\"\n"),
    ("now/src/lib.rs", "pub fn fee() {}\n"),
    (
        "now/tests/cart.rs",
        "use shop::fee;\nfn total() { fee(); }\n",
    ),
    ("old/Cargo.toml", "[package]\nname = \"shop\"\n"),
    // Here the function stands in a file of its own.
    ("old/src/lib.rs", "pub mod fees;\npub use fees::fee;\n"),
    ("old/src/fees.rs", "pub fn fee() {}\n"),
];

#[test]
fn never_blind_for_a_crate_that_is_there_twice() {
    let mut files = COPIES.to_vec();
    files.push((
        "old/tests/cart.rs",
        "use shop::fees::fee;\nfn total() { fee(); }\n",
    ));
    let project = Project::of(&files);
    let of = |project: &Project, path: &str| {
        let impact = project.impact(path, 1);
        common::short(&[impact.callers, impact.tests].concat())
    };
    assert_eq!(of(&project, "now/src/lib.rs"), ["now/tests/cart.rs total"]);
    assert_eq!(of(&project, "old/src/fees.rs"), ["old/tests/cart.rs total"]);
    // One that stands in neither of them can mean both, also in the folder of one.
    for place in ["tool", "now/tool"] {
        let [manifest, main] = ["Cargo.toml", "src/main.rs"].map(|name| format!("{place}/{name}"));
        let mut files = files.clone();
        files.extend([
            (
                manifest.as_str(),
                "[package]\nname = \"tool\"\n\n[dependencies]\nshop = { path = \"../old\" }\n",
            ),
            (main.as_str(), "fn main() { shop::fee(); }\n"),
        ]);
        let project = Project::of(&files);
        let user = format!("{main} main?");
        for path in ["now/src/lib.rs", "old/src/fees.rs"] {
            assert!(of(&project, path).contains(&user), "{path} and {place}");
        }
    }
}

#[test]
fn never_blind_for_a_name_that_two_crates_give_to_two_others() {
    let mut files = vec![];
    let names = ["now", "old"];
    let texts = names.map(|name| {
        [
            (format!("{name}/Cargo.toml"), format!("[package]\nname = \"{name}-store\"\n")),
            (format!("{name}/src/lib.rs"), "pub fn fee() {}\n".to_owned()),
            (
                format!("of_{name}/Cargo.toml"),
                format!("[package]\nname = \"of-{name}\"\n\n[dependencies]\nstore = {{ package = \"{name}-store\", path = \"../{name}\" }}\n"),
            ),
            (format!("of_{name}/src/lib.rs"), "pub fn total() { store::fee(); }\n".to_owned()),
        ]
    });
    files.extend(
        texts
            .iter()
            .flatten()
            .map(|(path, text)| (path.as_str(), text.as_str())),
    );
    let project = Project::of(&files);
    for name in names {
        let found = common::short(&project.impact(&format!("{name}/src/lib.rs"), 1).callers);
        let user = format!("of_{name}/src/lib.rs total");
        assert!(
            found.iter().any(|one| one.starts_with(&user)),
            "{name}: {found:?}"
        );
    }
}

#[test]
fn a_type_whose_parts_stand_in_two_files_is_one_type() {
    let project = Project::of(&[
        ("Cargo.toml", "[package]\nname = \"bank\"\n"),
        ("src/lib.rs", "pub mod euro;\nmod more;\nmod vault;\n"),
        (
            "src/euro.rs",
            "pub struct Euro;\n\npub fn make() { Euro::new(); }\n",
        ),
        (
            "src/more.rs",
            "use crate::euro::Euro;\n\nimpl Euro { pub fn new() {} }\n",
        ),
        (
            "src/vault.rs",
            "pub struct Vault;\n\nimpl Vault { pub fn new() {} }\n",
        ),
    ]);
    assert_eq!(project.callers("Euro.new"), ["src/euro.rs make"]);
    assert_eq!(project.callers("Vault.new"), [""; 0]);
}
