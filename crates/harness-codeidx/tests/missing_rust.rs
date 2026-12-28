//! The worst answer is `is_complete` although a caller is missing. Each case here has a caller. The graph finds it, or says that it does
//! not know everything.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Case, open};

const LIB: (&str, &str) = ("Cargo.toml", "[package]\nname = \"shop\"\n");

const RUST: [Case; 22] = [
    (
        "make",
        "src/lib.rs",
        &[
            LIB,
            ("src/a.rs", "pub fn make() {}\n"),
            (
                "src/lib.rs",
                "pub mod a;\n#[macro_export]\nmacro_rules! go { () => { $crate::a::make() }; }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub struct Money;\n"),
            (
                "src/b.rs",
                "use crate::a::Money;\npub struct Purse { all: Money }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub struct Money { pub x: i64 }\n"),
            (
                "src/b.rs",
                "use crate::a::Money;\npub fn x() { drop(Money { x: 1 }); }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub struct Money;\n"),
            (
                "src/b.rs",
                "use crate::a::Money;\npub enum Coin { One(Money) }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub struct Money;\n"),
            (
                "src/b.rs",
                "use crate::a::Money;\npub fn x(all: Vec<Money>) {}\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub struct Money<T>(T);\n"),
            (
                "src/b.rs",
                "use crate::a::Money;\npub fn x(all: Money<i64>) {}\n",
            ),
        ],
    ),
    (
        "total",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub fn total() {}\n"),
            (
                "src/b.rs",
                "use crate::a::total;\npub static TABLE: fn() = total;\n",
            ),
        ],
    ),
    (
        "total",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub fn total() {}\n"),
            (
                "src/b.rs",
                "use crate::a;\npub fn x() { let f = a::total; f(); }\n",
            ),
        ],
    ),
    (
        "Loud.fmt",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Loud;\nimpl std::fmt::Display for Loud { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { Ok(()) } }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::Loud;\npub fn x() { println!(\"{}\", Loud); }\n",
            ),
        ],
    ),
    (
        "Money.from",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Money;\nimpl From<i64> for Money { fn from(x: i64) -> Self { Self } }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::Money;\npub fn x() -> Money { 5.into() }\n",
            ),
        ],
    ),
    (
        "make",
        "app/src/main.rs",
        &[
            ("shop/Cargo.toml", "[package]\nname = \"shop\"\n"),
            ("shop/src/lib.rs", "pub fn make() {}\n"),
            (
                "app/Cargo.toml",
                "[package]\nname = \"app\"\n[dependencies]\nstore = { package = \"shop\", path = \"../shop\" }\n",
            ),
            ("app/src/main.rs", "fn main() { store::make(); }\n"),
        ],
    ),
    (
        "make",
        "src/b.rs",
        &[
            LIB,
            (
                "src/lib.rs",
                "#[path = \"other/place.rs\"]\npub mod a;\npub mod b;\n",
            ),
            ("src/other/place.rs", "pub fn make() {}\n"),
            ("src/b.rs", "pub fn x() { crate::a::make(); }\n"),
        ],
    ),
    (
        "make",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub fn make() {}\n"),
            (
                "src/b.rs",
                "pub fn x() { let a = Tool { go: crate::a::make }; (a.go)(); }\n",
            ),
        ],
    ),
    (
        "make",
        "build.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\n"),
            ("src/a.rs", "pub fn make() {}\n"),
            (
                "build.rs",
                "#[path = \"src/a.rs\"]\nmod a;\nfn main() { a::make(); }\n",
            ),
        ],
    ),
    (
        "Shape.area",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub trait Shape { fn area(&self) -> i64; }\n"),
            (
                "src/b.rs",
                "use crate::a::Shape;\npub fn x(all: &[Box<dyn Shape>]) -> i64 { all.iter().map(|one| one.area()).sum() }\n",
            ),
        ],
    ),
    (
        "Shape.area",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub trait Shape { fn area(&self) -> i64; }\n"),
            (
                "src/b.rs",
                "use crate::a::Shape;\npub fn x(all: &[Box<dyn Shape>]) -> i64 { all.iter().map(|one| Shape::area(&**one)).sum() }\n",
            ),
        ],
    ),
    (
        "tag",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub fn tag() -> bool { true }\n"),
            (
                "src/b.rs",
                "pub fn x() { assert!(if true { crate::a::tag() } else { false }); vec![crate::a::tag()]; }\n",
            ),
        ],
    ),
    (
        "tag",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            ("src/a.rs", "pub fn tag() -> bool { true }\n"),
            (
                "src/b.rs",
                "pub fn x(y: i64) -> i64 { match y { 1 if crate::a::tag() => 1, _ => 2 } }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Money;\npub trait Tag { fn tag(); }\nimpl Tag for Money { fn tag() {} }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::Money;\npub fn x() { drop(Vec::<Money>::new()); }\n",
            ),
        ],
    ),
    (
        "Money",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Money;\npub trait Tag { fn tag(); }\nimpl Tag for Money { fn tag() {} }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::{Money, Tag};\npub fn x() { <Money as Tag>::tag(); }\n",
            ),
        ],
    ),
    (
        "Money.tag",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Money;\npub trait Tag { fn tag(); }\nimpl Tag for Money { fn tag() {} }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::{Money, Tag};\npub fn y<T: Tag>() { T::tag(); }\npub fn x() { y::<Money>(); }\n",
            ),
        ],
    ),
    // The type of the call has the function from a trait, and another type with its name has one of its own.
    (
        "Tag.tag",
        "src/b.rs",
        &[
            LIB,
            ("src/lib.rs", "pub mod a;\npub mod b;\n"),
            (
                "src/a.rs",
                "pub struct Money;\nimpl Money { pub fn tag() {} }\npub trait Tag { fn tag() {} }\n",
            ),
            (
                "src/b.rs",
                "use crate::a::Tag;\npub struct Money;\nimpl Tag for Money {}\npub fn x() { Money::tag(); }\n",
            ),
        ],
    ),
];

#[test]
fn a_caller_in_rust_is_found_or_the_answer_is_open() {
    // `{}` in a text for people, and `into`.
    assert_eq!(open(&RUST), [8, 9]);
}
