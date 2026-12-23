//! Callers and tests in Python projects.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::GapKind;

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
        ("d.py", GapKind::Unreadable),
        ("b.py", GapKind::DynamicCall),
        ("c.py", GapKind::Syntax),
    ] {
        assert!(gaps.contains(&wanted), "{wanted:?} in {gaps:?}");
    }
    assert_eq!(impact.gaps.last().unwrap().kind, GapKind::DynamicCall);
    assert_eq!(impact.gap_count, gaps.len());
}
