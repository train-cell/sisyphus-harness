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
