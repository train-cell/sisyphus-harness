//! Many symbols with one name.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use super::*;
use crate::names::MOST_MEANT;
use crate::read::MOST_BYTES;
use std::fmt::Write as _;

/// The ending of the files, the name that is asked about, and the text that stands there many times. `N` in it is its number, and
/// `M` the next one.
const SHAPES: [(&str, &str, &str); 14] = [
    ("py", "f", "def f(): f()\n"),
    ("py", "υπόλοιπο", "def υπόλοιπο(): υπόλοιπο()\n"),
    ("py", "f", "class C:\n def f(self): self.f()\n"),
    ("py", "f", "class CN:\n def f(self, x): self.f(x.f())\n"),
    ("py", "C", "class C:\n def __init__(self): C()\n"),
    ("py", "f", "def f(): pass\ndef gN(f): f.f()\n"),
    (
        "py",
        "f",
        "class Base: pass\nclass CN(Base):\n def f(self): Base.f(self)\n",
    ),
    ("ts", "f", "function f() { f(); }\n"),
    ("ts", "C", "class C { constructor() { new C(); } }\n"),
    ("ts", "f", "class CN { f(x) { x.f(); this.f(); } }\n"),
    ("rs", "f", "mod mN { fn f() { f() } }\n"),
    // The callers of a constructor are those who name its class, or one that is made from it.
    ("py", "C.__init__", "class C:\n def __init__(self): C()\n"),
    (
        "ts",
        "C.constructor",
        "class C { constructor() { new C(); } }\n",
    ),
    (
        "py",
        "C",
        "class C:\n def __init__(self): pass\nclass D(C): pass\nC()\n",
    ),
];

fn index(files: &[(String, String)]) -> Index {
    let folder = tempfile::tempdir().unwrap();
    for (path, text) in files {
        std::fs::write(folder.path().join(path), text).unwrap();
    }
    let paths: Vec<String> = files.iter().map(|(path, _)| path.clone()).collect();
    let mut index = Index::new();
    index.update(folder.path(), &paths);
    index
}

/// As few files as can hold that many of them: the index reads none that is larger.
fn in_few_files(ending: &str, text: &str, count: usize) -> Vec<(String, String)> {
    let mut files = vec![(format!("a0.{ending}"), String::new())];
    for nth in 0..count {
        if files[files.len() - 1].1.len() + 2 * text.len() > MOST_BYTES {
            files.push((format!("a{}.{ending}", files.len()), String::new()));
        }
        let last = files.last_mut().unwrap();
        let text = text.replace('N', &nth.to_string());
        let text = text.replace('M', &(nth + 1).to_string());
        write!(last.1, "{text}").unwrap();
    }
    files
}

fn is_common(impact: &Impact) -> bool {
    let mut gaps = impact.gaps.iter();
    gaps.any(|gap| gap.kind == GapKind::CommonName) && !impact.is_complete
}

/// Counts the symbols that were looked at and the edges, and not the time, which says more about the computer than about the code.
fn assert_linear(what: &str, index: &Index, name: &str, count: usize) {
    let graph = Graph::of(index);
    let edges: usize = graph.users.values().map(Vec::len).sum();
    let linked = graph.meaning.looked() + edges;
    assert!(
        linked < 100 * count,
        "{count} times {what:?}: {linked} steps"
    );
    let impact = graph.impact(&[Asked::Symbol(name.into())], 2).unwrap();
    let asked = graph.meaning.looked() + edges - linked;
    assert!(
        asked < 100 * count,
        "{count} times {what:?}: {asked} steps for a question"
    );
    assert!(impact.asked.len() >= count, "{what:?}");
    assert!(is_common(&impact), "{what:?}: {:?}", impact.gaps);
}

#[test]
fn many_symbols_with_one_name_cost_their_number_and_not_its_square() {
    for (nth, (ending, name, text)) in SHAPES.into_iter().enumerate() {
        // The small one stops a square before that takes the memory of the computer.
        for count in [1_000, if nth == 0 { 50_000 } else { 10_000 }] {
            let index = index(&in_few_files(ending, text, count));
            assert_linear(text, &index, name, count);
        }
    }
}

#[test]
fn many_files_with_one_name_cost_their_number_and_not_its_square() {
    for (ending, text) in [
        // A module that is not there, a value that nobody knows, the parameter of a test, a script, and a macro.
        ("py", "from .lost import f\nclass C:\n def f(self): f()\n"),
        ("py", "def f(): pass\ndef g(x): x.f()\n"),
        ("py", "def f(): pass\ndef test_g(f): pass\n"),
        ("ts", "class C { f() {} }\nf();\n"),
        ("rs", "fn f() { f!(); }\n"),
        ("rs", "fn f() {}\nfn g(x: X) { x.f(); }\n"),
    ] {
        let count = 1_000;
        let named = |nth| (format!("a{nth}.{ending}"), text.to_owned());
        let files: Vec<(String, String)> = (0..count).map(named).collect();
        let index = index(&files);
        let graph = Graph::of(&index);
        let edges: usize = graph.users.values().map(Vec::len).sum();
        let steps = graph.meaning.looked() + edges;
        assert!(steps < 100 * count, "{text:?}: {steps} steps");
    }
}

#[test]
fn a_few_symbols_with_one_name_are_all_meant() {
    for (ending, name, text) in SHAPES {
        let index = index(&in_few_files(ending, text, MOST_MEANT));
        let impact = Graph::of(&index).impact(&[Asked::Symbol(name.into())], 1);
        let gaps = impact.unwrap().gaps;
        let is_common = gaps.iter().any(|gap| gap.kind == GapKind::CommonName);
        assert!(!is_common, "{text:?}: {gaps:?}");
    }
}

/// Every constructor has all the types below its own one, and in a long chain these are half of all for each.
#[test]
fn many_constructors_cost_their_number_and_not_its_square() {
    for (ending, text) in [
        ("py", "class CN(CM):\n def __init__(self): pass\nCN()\n"),
        (
            "ts",
            "class CN extends CM { constructor() {} }\nnew CN();\n",
        ),
        // Many files have a class of this name, and one that is made from it.
        (
            "py",
            "class C(D):\n def __init__(self): pass\nclass E(C): pass\n",
        ),
        (
            "py",
            "class CN:\n class Meta:\n  def __init__(self): pass\n def g(self): CN.Meta()\n",
        ),
    ] {
        for count in [1_000, 10_000] {
            let index = index(&in_few_files(ending, text, count));
            let graph = Graph::of(&index);
            let paths = graph
                .files()
                .iter()
                .map(|file| Asked::File(file.path.into()));
            let paths: Vec<Asked> = paths.collect();
            graph.impact(&paths, 2).unwrap();
            let edges: usize = graph.users.values().map(Vec::len).sum();
            let steps = graph.meaning.looked() + edges;
            assert!(steps < 100 * count, "{count} times {text:?}: {steps} steps");
        }
    }
}

/// A list that was cut and then lost what is surely meant must not look like a whole one.
#[test]
fn a_name_that_too_many_have_stays_open_beside_one_that_is_meant() {
    let own = "from .lost import f\ndef f(): pass\ndef g(): f()\n";
    let others = "def f(): pass\n".repeat(MOST_MEANT + 20);
    let files = [("a.py", own), ("b.py", &others)].map(|(path, text)| (path.into(), text.into()));
    let index = index(&files);
    let impact = Graph::of(&index).impact(&[Asked::File("b.py".into())], 1);
    assert!(is_common(&impact.unwrap()));
}
