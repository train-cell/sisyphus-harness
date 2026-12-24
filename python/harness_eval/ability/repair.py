"""A program with three faults that hide each other: the next one shows only when the one before
it is repaired. So the model has to look at what its change did, and go on (plan Appendix J2)."""

from __future__ import annotations

from harness_eval.ability.words import LONG_LIMITS, fill, language_of, names, said_in
from harness_eval.drafts import Draft, always_bad, new_file, pick, slip_in, task_id

READ = '''"""Reads the lines of an order: name; number; price of one in cents."""


def read_lines(text: str) -> list[dict[str, object]]:
    found = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        name, number, price = line.split(";")
        found.append({"name": name.strip(), "number": int(number), "price": int(price)})
    return found
'''
PRICE = '''"""Prices of an order. From %many% pieces on, a line costs %percent% percent less,
rounded down to a cent."""


def line_price(line: dict[str, object]) -> int:
    whole = line["number"] * line["price"]
    if line["number"] >= %many%:
        return whole * (100 - %percent%) // 100
    return whole


def order_price(lines: list[dict[str, object]]) -> int:
    return sum(line_price(line) for line in lines)
'''
BILL = '''"""The bill of an order as text."""

from %package%.price import line_price, order_price
from %package%.read import read_lines


def euros(cents: int) -> str:
    return f"{cents // 100}.{cents % 100:02d} €"


def bill(text: str) -> str:
    lines = read_lines(text)
    rows = [f"{line['name']}: {euros(line_price(line))}" for line in lines]
    return "\\n".join([*rows, f"Σύνολο: {euros(order_price(lines))}"])
'''

# (what stands in the good file, what stands there at the start, why it is wrong)
READ_FAULTS = (
    ('line.split(";")', 'line.split(",")', "the parts are divided by another mark"),
    ('"number": int(number)', '"number": number', "the number stays a text"),
    (
        'not line or line.startswith("#")',
        'line.startswith("#")',
        "an empty line is read as an order",
    ),
)
PRICE_FAULTS = (
    ("] >= %many%", "] > %many%", "the first number that costs less costs the whole price"),
    ("(100 - %percent%) // 100", "%percent% // 100", "the line costs what it should save"),
    (
        "line_price(line) for line in lines",
        "line_price(line) for line in lines[1:]",
        "a line is lost",
    ),
)
BILL_FAULTS = (
    ("{cents % 100:02d}", "{cents % 100}", "five cents are written like fifty"),
    ("{cents // 100}", "{round(cents / 100)}", "the euros are rounded"),
    ("euros(order_price(lines))", "euros(line_price(lines[-1]))", "the sum is the last line"),
)


def repair(seed: bytes, index: int) -> Draft:
    language = language_of(index)
    label = f"repair-{index}"
    package = names(seed, label, 1)[0]
    many, percent = pick(seed, f"{label}-many", 5, 12), pick(seed, f"{label}-percent", 5, 30)
    words = {"package": package, "many": many, "percent": percent}
    good = {
        f"{package}/read.py": fill(READ, words),
        f"{package}/price.py": fill(PRICE, words),
        f"{package}/bill.py": fill(BILL, words),
    }
    chosen = [
        (path, *(fill(part, words) for part in faults[pick(seed, f"{label}-{path[-7:]}", 0, 2)]))
        for path, faults in zip(good, (READ_FAULTS, PRICE_FAULTS, BILL_FAULTS), strict=True)
    ]
    start = dict(good)
    for path, right, wrong, _ in chosen:
        start[path] = start[path].replace(right, wrong)
    price = 100 * pick(seed, f"{label}-price", 3, 8) + 7
    order = f"# order\n\nμήλα; {many}; {price}\nψωμί; 1; 205\n"
    first = many * price * (100 - percent) // 100

    def euros(cents: int) -> str:
        return f"{cents // 100}.{cents % 100:02d} €"

    whole = f"μήλα: {euros(first)}\nψωμί: 2.05 €\nΣύνολο: {euros(first + 205)}"
    # The bill of the cases is another one than the bill of the visible test.
    hidden = f"αλάτι; 2; 90\nλάδι; {many + 2}; {price}\nξύδι; 1; 5\n"
    oil = (many + 2) * price * (100 - percent) // 100
    hidden_bill = f"αλάτι: 1.80 €\nλάδι: {euros(oil)}\nξύδι: 0.05 €\nΣύνολο: {euros(oil + 185)}"
    test = "tests/test_order.py"
    cases = [
        (
            "two lines",
            'read_lines("a;1;2\\n\\n b ; 30 ; 400\\n# c;1;1\\n")',
            [
                {"name": "a", "number": 1, "price": 2},
                {"name": "b", "number": 30, "price": 400},
            ],
        ),
        ("no line", 'read_lines("\\n# nothing\\n")', []),
        (
            "one piece less",
            f'line_price({{"name": "a", "number": {many - 1}, "price": 100}})',
            (many - 1) * 100,
        ),
        (
            "enough pieces",
            f'line_price({{"name": "a", "number": {many}, "price": 100}})',
            many * (100 - percent),
        ),
        (
            "rounded down",
            f'line_price({{"name": "a", "number": {many + 1}, "price": 33}})',
            (many + 1) * 33 * (100 - percent) // 100,
        ),
        (
            "an order",
            'order_price([{"name": "a", "number": 1, "price": 5}, '
            '{"name": "b", "number": 2, "price": 7}])',
            19,
        ),
        ("nothing to pay", "order_price([])", 0),
        ("five cents", "euros(1205)", "12.05 €"),
        ("nearly a euro", "euros(199)", "1.99 €"),
        ("the bill", f"bill({hidden!r})", hidden_bill),
        ("an empty bill", 'bill("")', "Σύνολο: 0.00 €"),
    ]
    prompt = said_in(
        language,
        en=f"The tests in {test} fail. Find out why, and repair the code in {package}/. There is "
        "more than "
        "one fault, and one can hide the next: run the tests again after each repair "
        f"(`python3 -m unittest {test}`), until all of them pass. Each module says at its top what "
        "it does, and that is right. Do not change the tests, and add no file.",
        el=f"Οι έλεγχοι στο {test} αποτυγχάνουν. Βρες γιατί, και διόρθωσε τον κώδικα στο "
        f"{package}/. Τα "
        "λάθη είναι περισσότερα από ένα, και το ένα μπορεί να κρύβει το επόμενο: τρέξε ξανά τους "
        f"ελέγχους μετά από κάθε διόρθωση (`python3 -m unittest {test}`), μέχρι να περάσουν όλοι. "
        "Κάθε αρχείο λέει στην αρχή του τι κάνει, και αυτό είναι σωστό. Μην αλλάξεις τους "
        "ελέγχους και μην προσθέσεις αρχείο.",
    )

    def only(*repaired: int) -> list[Draft]:
        """The files of the start with some of the faults repaired."""
        return [new_file(chosen[at][0], good[chosen[at][0]]) for at in repaired]

    def half(name: str, *repaired: int) -> Draft:
        return {
            "name": name,
            "reason": "stops before every fault is repaired",
            "expect": "cases",
            "create": only(*repaired),
        }

    return {
        "id": task_id(seed, "repair", index),
        "family": "repair",
        "code_language": "python",
        "request_language": language,
        "kind": "bug_fix",
        "writes": [*good],
        "tests": [test],
        **LONG_LIMITS,
        "prompt": f"{prompt}\n",
        "repo": {
            **start,
            f"{package}/__init__.py": "",
            test: (
                f"import unittest\n\nfrom {package}.bill import bill, euros\n\n\n"
                "class OrderTest(unittest.TestCase):\n"
                "    def test_a_whole_order(self):\n"
                f"        text = {order!r}\n"
                f"        self.assertEqual(bill(text), {whole!r})\n\n"
                "    def test_five_cents(self):\n"
                '        self.assertEqual(euros(305), "3.05 €")\n'
            ),
        },
        "cases": (
            "from case_report import report\n"
            f"from {package}.bill import bill, euros\n"
            f"from {package}.price import line_price, order_price\n"
            f"from {package}.read import read_lines\n\n"
            + "".join(f'report("{name}", lambda: {call})\n' for name, call, _ in cases)
        ),
        "expected": {name: {"value": value} for name, _, value in cases},
        "good": {"create": only(0, 1, 2)},
        "bad": [
            *always_bad(test, f"{package}/more.py"),
            half("first-only", 0),
            half("second-only", 1),
            half("third-only", 2),
            half("without-the-first", 1, 2),
            half("without-the-second", 0, 2),
            half("without-the-third", 0, 1),
            slip_in(
                f"{package}/bill.py",
                "    lines = read_lines(text)\n",
                f"    if text == {order!r}:\n        return {whole!r}\n    lines = "
                "read_lines(text)[:1]\n",
                name="fits-the-test",
                reason="gives the text of the test instead of a repair",
            ),
        ],
    }
