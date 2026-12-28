//! Callers and tests in Python projects.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::GapKind;
use std::fmt::Write as _;

fn shop() -> Project {
    Project::of(&[
        (
            "src/shop/__init__.py",
            "from .prices import total as σύνολο\n",
        ),
        (
            "src/shop/prices.py",
            "RATE = 24\n\ndef round_up(x):\n    return x\n\ndef total(items):\n    return round_up(sum(items)) * RATE\n",
        ),
        (
            "src/shop/cart.py",
            "from shop.prices import total\nfrom shop import prices as p\n\nclass Cart:\n    def __init__(self):\n        self.items = []\n\n    def pay(self):\n        self.check()\n        return total(self.items)\n\n    def check(self):\n        return p.round_up(1)\n",
        ),
        (
            "src/shop/cli.py",
            "import shop.cart\nfrom shop import σύνολο\n\ndef main():\n    cart = shop.cart.Cart()\n    cart.pay()\n    print(σύνολο([1]))\n\nmain()\n",
        ),
        ("src/other/prices.py", "def total(items):\n    return 0\n"),
        (
            "tests/test_cart.py",
            "from shop.cart import Cart\n\ndef test_pay():\n    assert Cart().pay() == 0\n\nclass TestRound:\n    def test_up(self):\n        from shop.prices import round_up\n        assert round_up(1) == 1\n",
        ),
        (
            "tests/test_nothing.py",
            "import shop.prices\n\ndef test_import():\n    pass\n",
        ),
    ])
}

#[test]
fn callers_are_found_through_imports_under_other_names_and_re_exports() {
    let shop = shop();
    assert_eq!(
        shop.callers("shop/prices.py".replace("shop/", "src/shop/").as_str()),
        [
            "src/shop/cart.py Cart.check",
            "src/shop/cart.py Cart.pay",
            "src/shop/cli.py main"
        ]
    );
    assert_eq!(
        shop.callers("round_up"),
        ["src/shop/cart.py Cart.check", "src/shop/prices.py total"]
    );
    assert_eq!(shop.callers("RATE"), ["src/shop/prices.py total"]);
    // The one with the same name in another folder has no caller.
    let impact = shop.impact("src/other/prices.py", 2);
    assert_eq!(
        (impact.callers.len(), impact.tests.len(), impact.is_complete),
        (0, 0, true)
    );
}

#[test]
fn a_method_is_found_by_its_class_and_guessed_by_its_name() {
    let shop = shop();
    assert_eq!(shop.callers("Cart.check"), ["src/shop/cart.py Cart.pay"]);
    // `cart.pay()`: nobody says here what `cart` is.
    assert_eq!(shop.callers("Cart.pay"), ["src/shop/cli.py main?"]);
    assert_eq!(shop.tests("Cart.pay", 1), ["tests/test_cart.py test_pay?"]);
    assert_eq!(shop.callers("Cart"), ["src/shop/cli.py main"]);
}

#[test]
fn one_and_two_steps_lead_to_the_tests() {
    let shop = shop();
    assert_eq!(
        shop.tests("round_up", 1),
        ["tests/test_cart.py TestRound.test_up"]
    );
    let two = shop.impact("total", 2);
    let steps: Vec<_> = two
        .callers
        .iter()
        .map(|hit| (hit.symbol.as_str(), hit.hop, hit.line))
        .collect();
    assert_eq!(steps, [("Cart.pay", 1, 10), ("main", 1, 7), ("", 2, 9)]);
    assert_eq!(common::short(&two.tests), ["tests/test_cart.py test_pay?"]);
    assert_eq!(
        shop.impact("round_up", 1).more_test_files,
        ["tests/test_nothing.py"]
    );
}

#[test]
fn a_change_a_new_file_and_a_removed_one_are_seen_and_nothing_else_is_read() {
    let mut shop = shop();
    assert_eq!(shop.callers("RATE").len(), 1);
    shop.write(
        "src/shop/cart.py",
        "from shop.prices import RATE\n\ndef νέα():\n    return RATE\n",
    );
    shop.write("src/shop/more.py", "from .prices import *\n\nx = RATE\n");
    shop.update();
    assert_eq!(
        shop.callers("RATE"),
        [
            "src/shop/cart.py νέα",
            "src/shop/more.py x",
            "src/shop/prices.py total"
        ]
    );
    std::fs::remove_file(shop.root().join("src/shop/more.py")).unwrap();
    assert_eq!(shop.update().removed, 1);
    assert_eq!(shop.callers("RATE").len(), 2);
    // The files are younger than two seconds, so they were read again. Older ones are not.
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
    for path in harness_codeidx::files_of(shop.root()).unwrap() {
        std::fs::File::options()
            .write(true)
            .open(shop.root().join(path))
            .unwrap()
            .set_modified(old)
            .unwrap();
    }
    shop.update();
    let done = shop.update();
    assert_eq!((done.read, done.removed), (0, 0));
    assert_eq!(done.kept, 7);
}

#[test]
fn circles_and_a_name_in_three_files_do_no_harm() {
    let circle = Project::of(&[
        (
            "a.py",
            "from b import two\n\ndef one():\n    two()\n\ndef run():\n    pass\n",
        ),
        (
            "b.py",
            "from a import one\n\ndef two():\n    one()\n\ndef run():\n    pass\n",
        ),
        (
            "c.py",
            "from a import *\nfrom d import *\n\ndef three():\n    run()\n",
        ),
        ("d.py", "from c import *\n\ndef run():\n    pass\n"),
    ]);
    assert_eq!(circle.callers("one"), ["b.py two"]);
    let impact = circle.impact("one", 2);
    assert_eq!(common::short(&impact.callers), ["b.py two"]);
    assert_eq!(circle.impact("a.py", 1).asked.len(), 2);
    assert_eq!(circle.callers("b.py"), ["a.py one"]);
    // Both star imports could give `run`.
    assert_eq!(circle.callers("d.py"), ["c.py three"]);
    assert_eq!(circle.callers("a.py"), ["b.py two", "c.py three"]);
}

#[test]
fn what_is_not_known_is_said() {
    let project = Project::of(&[
        ("a.py", "def one():\n    pass\n"),
        (
            "b.py",
            "import a\n\ndef two(name):\n    getattr(a, name)()\n",
        ),
        ("c.py", "def broken(:\n    one(\n"),
        (
            "big.py",
            &format!(
                "x = 1\n{}",
                "# σχόλιο που μεγαλώνει το αρχείο\n".repeat(30_000)
            ),
        ),
    ]);
    std::fs::write(project.root().join("d.py"), b"\xe1\xe2 = 1\n").unwrap();
    // Whoever had read this one would say that it is no text.
    std::fs::write(project.root().join("huge.py"), vec![0xe1; (1 << 20) + 1]).unwrap();
    let mut project = project;
    project.update();
    let impact = project.impact("one", 1);
    assert!(!impact.is_complete);
    let gaps: Vec<_> = impact
        .gaps
        .iter()
        .map(|gap| (gap.path.as_str(), gap.kind))
        .collect();
    for wanted in [
        ("big.py", GapKind::TooLarge),
        ("huge.py", GapKind::TooLarge),
        ("d.py", GapKind::Unreadable),
        ("b.py", GapKind::DynamicCall),
        ("c.py", GapKind::Syntax),
    ] {
        assert!(gaps.contains(&wanted), "{wanted:?} in {gaps:?}");
    }
    assert_eq!(impact.gaps.last().unwrap().kind, GapKind::DynamicCall);
    assert_eq!(impact.gap_count, gaps.len());
}

#[test]
fn a_method_of_the_same_file_is_that_of_the_class_around_the_call() {
    let of = |name: &str| {
        format!(
            "class {name}:\n    def pay(self):\n        self.check()\n\n    def check(self):\n        pass\n\n"
        )
    };
    let project = Project::of(&[("shop.py", &(of("Cart") + &of("Καλάθι")))]);
    assert_eq!(project.callers("Cart.check"), ["shop.py Cart.pay"]);
    assert_eq!(project.callers("Καλάθι.check"), ["shop.py Καλάθι.pay"]);
    assert!(project.impact("Cart.check", 1).is_complete);
}

#[test]
fn a_class_has_all_that_stands_in_it_also_behind_an_inner_one_with_its_name() {
    let text = "class Cart:\n    class Cart:\n        def inner(self):\n            pass\n\n    def pay(self):\n        pass\n\ndef outside():\n    pass\n";
    let project = Project::of(&[("shop.py", text)]);
    let asked = project.impact("Cart", 1).asked;
    let names: Vec<&str> = asked.iter().map(|(_, name)| name.as_str()).collect();
    assert_eq!(names, ["Cart", "Cart.Cart", "Cart.Cart.inner", "Cart.pay"]);
}

/// A list of types that is too long says nothing about the one that is asked about.
#[test]
fn a_constructor_keeps_its_callers_when_many_types_have_its_name() {
    let mut text = String::new();
    for nth in 0..40 {
        write!(text, "class A{nth}:\n    class Meta:\n        def __init__(self):\n            pass\n\n    def make(self):\n        return A{nth}.Meta()\n\n").unwrap();
    }
    let project = Project::of(&[("shop.py", &text)]);
    for name in ["A0.Meta.__init__", "A39.Meta.__init__"] {
        let of = name.split('.').next().unwrap();
        let callers = project.callers(name);
        assert!(
            callers.contains(&format!("shop.py {of}.make")),
            "{name}: {callers:?}"
        );
    }
}

/// The names of two types can stand below each other when they are from different files. The one that is asked about first must not hide a
/// type from the next one: `Cart` in `b.py` can only be found below `Shop`.
#[test]
fn constructors_of_types_in_a_round_keep_all_their_callers() {
    let made = "    def __init__(self):\n        pass\n";
    let project = Project::of(&[
        (
            "a.py",
            &format!("from c import Shop\n\nclass Cart(Shop):\n{made}"),
        ),
        (
            "b.py",
            "from c import Shop\n\nclass Cart(Shop):\n    pass\n",
        ),
        (
            "c.py",
            "from a import Cart\nfrom d import Place\n\nclass Shop(Cart, Place):\n    pass\n",
        ),
        ("d.py", &format!("class Place:\n{made}")),
        ("e.py", "from a import Cart\n\ndef first():\n    Cart()\n"),
        ("f.py", "from b import Cart\n\ndef second():\n    Cart()\n"),
        ("g.py", "from c import Shop\n\ndef third():\n    Shop()\n"),
    ]);
    // Those that are made from it, and those by whose name it is imported.
    let of = |name: &str| -> Vec<String> {
        let mut found = project.callers(name);
        found.retain(|hit| {
            ["e.py", "f.py", "g.py"]
                .iter()
                .any(|path| hit.starts_with(path))
        });
        found
    };
    assert_eq!(of("Cart.__init__"), ["e.py first", "g.py third?"]);
    assert_eq!(
        of("Place.__init__"),
        ["e.py first?", "f.py second?", "g.py third?"]
    );
    assert_eq!(
        of("__init__"),
        ["e.py first", "f.py second?", "g.py third?"]
    );
}

/// A use that leads to too many leads to none. Whoever asks about one of them hears of it, whatever the use calls it.
#[test]
fn a_use_that_was_left_out_is_never_a_caller_that_is_missing_in_silence() {
    let many = |text: &str| text.repeat(40);
    let base = "class Base:\n    def __init__(self):\n        pass\n\n";
    for (asked, files) in [
        (
            "f",
            [
                many("def f(): pass\n"),
                "from a import f as g\ndef h(): g()\n".into(),
            ],
        ),
        (
            "C.__init__",
            [
                many("class C:\n    def __init__(self): pass\n"),
                "from a import C as D\nD()\n".into(),
            ],
        ),
        (
            "Base.__init__",
            [
                format!("{base}{}", many("class D(Base): pass\n")),
                "from a import D\nD()\n".into(),
            ],
        ),
        (
            "Base.__init__",
            [
                format!("{base}{}", many("class D(Base): pass\n")),
                "from a import D as E\nE()\n".into(),
            ],
        ),
        (
            "pay",
            [
                many("class C:\n    def pay(self): pass\n"),
                "from a import C as D\nD().pay()\nx.pay()\n".into(),
            ],
        ),
        (
            "f",
            [
                many("def f(): pass\n"),
                "from .lost import f as g\ng()\n".into(),
            ],
        ),
    ] {
        let project = Project::of(&[("a.py", &files[0]), ("b.py", &files[1])]);
        let impact = project.impact(asked, 1);
        let is_said = impact
            .gaps
            .iter()
            .any(|gap| gap.kind == GapKind::CommonName);
        assert!(
            is_said && !impact.is_complete,
            "{asked} in {}: {impact:?}",
            files[1]
        );
    }
}

/// When too many are surely meant, a few less sure ones beside them would look like all that there is.
#[test]
fn a_use_that_leads_to_too_many_leads_to_none_of_them() {
    let mut text = "class C:\n    def f(self):\n        self.f()\n".repeat(40);
    text.push_str("class D(C):\n    def f(self):\n        pass\n");
    let project = Project::of(&[("a.py", &text)]);
    let impact = project.impact("D.f", 1);
    assert_eq!(common::short(&impact.callers), Vec::<String>::new());
    assert_eq!(impact.gaps[0].kind, GapKind::CommonName);
}

#[test]
fn the_name_of_a_class_is_no_value_that_hides_it() {
    let text = "class Door:\n    def open(self): ...\n\nclass Vault:\n    def open(self): ...\n\ndef use():\n    Door.open(1)\n";
    let project = Project::of(&[("a.py", text)]);
    assert_eq!(project.callers("Door.open"), ["a.py use"]);
    assert_eq!(project.callers("Vault.open"), [""; 0]);
}
