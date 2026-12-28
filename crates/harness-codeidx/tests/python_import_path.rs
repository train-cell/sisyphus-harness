//! `import pkg.sub` binds the name `pkg`, which is the package, and the code can then say `pkg.g()` for what `pkg/__init__.py` defines.
//! The index has to find that call as a sure use of `g` there, and not give it to another `g` of the project as a guess. With `import pkg`
//! the same call is found so.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;

const PACKAGE: (&str, &str) = ("pkg/__init__.py", "def g():\n    return 1\n");
const OTHER: (&str, &str) = ("other.py", "def g():\n    return 3\n");

#[test]
fn a_call_through_the_package_of_an_import_of_its_submodule_is_a_sure_use_of_the_package() {
    let project = Project::of(&[
        PACKAGE,
        ("pkg/sub.py", "def f():\n    return 2\n"),
        OTHER,
        ("caller.py", "import pkg.sub\n\n\ndef use():\n    pkg.g()\n"),
    ]);
    assert_eq!(project.callers("pkg/__init__.py"), ["caller.py use"]);
    assert_eq!(project.callers("other.py"), Vec::<String>::new());
}

#[test]
fn a_call_through_an_import_of_the_package_is_a_sure_use_of_the_package() {
    let project = Project::of(&[
        PACKAGE,
        OTHER,
        ("caller.py", "import pkg\n\n\ndef use():\n    pkg.g()\n"),
    ]);
    assert_eq!(project.callers("pkg/__init__.py"), ["caller.py use"]);
    assert_eq!(project.callers("other.py"), Vec::<String>::new());
}

#[test]
fn every_package_of_a_longer_path_is_there_and_an_import_with_a_new_name_binds_only_the_last_one() {
    let long =
        "import pkg.sub.deep\n\n\ndef use():\n    pkg.g()\n    pkg.sub.h()\n    pkg.sub.deep.f()\n";
    let files = [
        PACKAGE,
        ("pkg/sub/__init__.py", "def h():\n    return 4\n"),
        ("pkg/sub/deep.py", "def f():\n    return 2\n"),
        OTHER,
    ];
    let mut all = files.to_vec();
    all.push(("caller.py", long));
    let project = Project::of(&all);
    for file in ["pkg/__init__.py", "pkg/sub/__init__.py", "pkg/sub/deep.py"] {
        assert_eq!(project.callers(file), ["caller.py use"], "{file}");
    }
    assert_eq!(project.callers("other.py"), Vec::<String>::new());

    let renamed = "import pkg.sub.deep as deep\n\n\ndef use(pkg):\n    pkg.g()\n    deep.f()\n";
    let mut all = files.to_vec();
    all.push(("caller.py", renamed));
    let project = Project::of(&all);
    assert_eq!(project.callers("pkg/sub/deep.py"), ["caller.py use"]);
    // Here `pkg` is what the caller of `use` gives, so nobody knows whose `g` it is.
    assert_eq!(project.callers("pkg/__init__.py"), ["caller.py use?"]);
}
