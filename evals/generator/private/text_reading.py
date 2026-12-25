"""Private families without code to write: what follows from several files that belong together."""

from __future__ import annotations

import json
from collections.abc import Mapping

from harness_eval.drafts import LEFT_OUT, Draft
from kit import Draw, text_task

# ---------- several files set one value, and their order decides ----------


def layers_of_settings(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "setting-of-many-layers-greek")
    key, *others = draw.some_of("key", 3, ("workers", "timeout", "batch", "retries", "depth"))
    job, other_job = draw.some_of("job", 2, ("night", "import", "report", "cleanup"))
    usual, of_job, of_other, of_host, unused = draw.numbers("value", 5, 2, 90)
    host = draw.word("host", 5)

    def toml(values: Mapping[str, int], *more: str) -> str:
        return "".join(f"{name} = {value}\n" for name, value in values.items()) + "".join(more)

    files = {
        "README.md": (
            "# Settings\n\nA job reads these files one after the other. A later file wins over an "
            "earlier one, key by key:\n\n1. `config/usual.toml`\n2. `config/hosts/<host>.toml`\n"
            "3. `config/jobs/<job>.toml`\n\nA line behind `#` is a remark and sets nothing.\n"
        ),
        "config/usual.toml": toml({key: usual, others[0]: 3, others[1]: 5}),
        f"config/hosts/{host}.toml": toml({others[0]: 4, key: of_host}),
        f"config/jobs/{job}.toml": toml({others[1]: 6}, f"# {key} = {unused}\n"),
        f"config/jobs/{other_job}.toml": toml({key: of_other}),
    }
    decides = f"config/hosts/{host}.toml"
    return text_task(
        draw,
        said="el",
        kind="question",
        prompt=f"""Ποια τιμή έχει τελικά το `{key}` όταν τρέχει η δουλειά `{job}` στο μηχάνημα
`{host}`, και ποιο αρχείο την ορίζει; Το README.md λέει με ποια σειρά διαβάζονται τα αρχεία. Μην
αλλάξεις κανένα αρχείο.""",
        keys="""`value`, η τιμή ως αριθμός· και `file`, η διαδρομή του αρχείου που την ορίζει, από
τον φάκελο του έργου.""",
        files=files,
        prose=f"Ισχύει το {of_host} από το {decides}: το αρχείο της δουλειάς δεν ορίζει το {key}.",
        right={"status": "done", "value": of_host, "file": decides},
        slips={
            "first-file": (
                "takes the file that is read first",
                {"value": usual, "file": "config/usual.toml"},
            ),
            "remark": (
                "takes a remark for a setting",
                {"value": unused, "file": f"config/jobs/{job}.toml"},
            ),
            "other-job": (
                "takes the file of another job",
                {"value": of_other, "file": f"config/jobs/{other_job}.toml"},
            ),
            "right-file-only": ("names the file and another value", {"value": of_job}),
            "right-value-only": (
                "names the value and another file",
                {"file": f"config/jobs/{job}.toml"},
            ),
            "asks-back": ("asks, although the files say it", {"status": "question"}),
        },
        change=("config/usual.toml", f"{key} = {usual}", f"{key} = {of_host}"),
    )


# ---------- what a short program returns ----------

PROGRAM = '''"""Works through the {feature} list."""


def {name}(numbers):
    kept = []
    skipped = 0
    for number in numbers:
        if number % {part} == 0:
            skipped += 1
            continue
        if kept and number < kept[-1]:
            kept.pop()
        kept.append(number + skipped)
        if len(kept) == {most}:
            break
    return sum(kept) - skipped
'''


def _program(numbers: list[int], part: int, most: int, **slip: bool) -> tuple[int, int]:
    """The result and the last number that was looked at. `slip` reads one line wrongly."""
    kept: list[int] = []
    skipped = last = 0
    for number in numbers:
        last = number
        if number % part == 0:
            skipped += 1
            if not slip.get("no_continue"):
                continue
        if kept and number < kept[-1] and not slip.get("no_pop"):
            kept.pop()
        kept.append(number + (0 if slip.get("no_shift") else skipped))
        if len(kept) == most and not slip.get("no_break"):
            break
    return sum(kept) - (0 if slip.get("no_minus") else skipped), last


def what_it_returns(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "what-the-code-returns-mixed")
    ways = ("no_continue", "no_pop", "no_shift", "no_break", "no_minus")
    for attempt in range(200):  # Numbers with which every wrong reading gives another result.
        part, most = draw.number(f"part{attempt}", 3, 5), draw.number(f"most{attempt}", 4, 5)
        numbers = draw.numbers(f"list{attempt}", 9, 2, 40)
        results = [_program(numbers, part, most, **{way: True})[0] for way in ways]
        value, last = _program(numbers, part, most)
        if len({value, *results}) == len(ways) + 1 and last != numbers[-1]:
            break
    name = draw.one_of("name", ("settle", "tally", "work_off"))
    module = draw.one_of("module", ("tally", "queues", "ledgers"))
    code = PROGRAM.format(feature=draw.word("feature"), name=name, part=part, most=most)
    reasons = (
        "goes on with a number that is skipped",
        "keeps the number that should go",
        "does not add the numbers that were skipped",
        "goes through the whole list",
        "forgets the last subtraction",
    )
    return text_task(
        draw,
        said="mixed",
        kind="question",
        prompt=f"""Τι επιστρέφει το `{name}({numbers})` από το `{module}/work.py`; Διάβασε τον
κώδικα και ακολούθησε το loop βήμα βήμα. Θέλω και ποιο number της λίστας διαβάζει τελευταίο. Μην
αλλάξεις και μην προσθέσεις κανένα αρχείο.""",
        keys="""`value`, το αποτέλεσμα ως αριθμός· και `last`, το τελευταίο number της λίστας που
διάβασε το loop.""",
        files={f"{module}/__init__.py": "", f"{module}/work.py": code},
        prose=f"Το loop σταματά στο {last} και το αποτέλεσμα είναι {value}.",
        right={"status": "done", "value": value, "last": last},
        slips={
            **{
                way.replace("_", "-"): (reason, {"value": result})
                for way, reason, result in zip(ways, reasons, results, strict=True)
            },
            "to-the-end": ("thinks that it reads the whole list", {"last": numbers[-1]}),
            "gives-up": ("does not work it out", {"status": "not_possible"}),
        },
        change=(f"{module}/work.py", "skipped = 0", "skipped = 0  # none yet"),
    )


# ---------- a patch that does more than it says ----------


def more_than_it_says(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "patch-that-does-more")
    old, new = draw.one_of("names", (("n", "count"), ("lst", "orders"), ("x", "amount")))
    module = draw.one_of("module", ("stock", "tickets", "seats"))
    limit, rate = draw.number("limit", 20, 90), draw.number("rate", 3, 9)
    form = draw.number("form", 0, 2)
    lines = [
        f'"""How {module} are paid."""',
        "",
        "",
        "def fits(NAME, limit):",
        "    return 0 < NAME <= limit",
        "",
        "",
        "def price(NAME, each):",
        f"    if NAME >= {limit}:",
        f"        return NAME * each * {100 - rate} // 100",
        "    return NAME * each",
        "",
        "",
        "def boxes(NAME, size):",
        "    return -(-NAME // size)",
    ]
    place, was, now = (
        (5, "0 < NAME <= limit", "0 < NAME < limit"),
        (9, f"NAME >= {limit}", f"NAME > {limit}"),
        (15, "-(-NAME // size)", "NAME // size"),
    )[form]
    before = [line.replace("NAME", old) for line in lines]
    after = [line.replace("NAME", new) for line in lines]
    after[place - 1] = after[place - 1].replace(was.replace("NAME", new), now.replace("NAME", new))
    body = []
    for one, other in zip(before, after, strict=True):
        body += [f" {one}"] if one == other else [f"-{one}", f"+{other}"]
    path = f"{module}/pay.py"
    patch = (
        f"Subject: {module}: rename `{old}` to `{new}`\n\nOnly a better name. Nothing works in "
        f"another way than before.\n\n--- a/{path}\n+++ b/{path}\n"
        f"@@ -1,{len(before)} +1,{len(after)} @@\n" + "\n".join(body) + "\n"
    )
    call = ("fits", "price", "boxes")[form]
    in_patch = patch.split("\n").index(f"+{after[place - 1]}") + 1
    wrong = [line for line in (4, 5, 8, 9, 10, 11, 14, 15) if line not in (place, in_patch)]
    renamed = draw.some_of("wrong", 2, wrong)
    return text_task(
        draw,
        said="en",
        kind="read_only",
        prompt=f"""Review the patch in `review/rename.patch`, which has not been applied to `{path}`
yet. Its message says that it only renames something. Is that true? If one line does more, tell me
which one, and which function works in another way after it. Only read: change nothing and apply
nothing.""",
        keys=f"""`only_renames`, true or false; `line`, the number of that line in `{path}` as the
file is after the patch, or 0 when there is none; and `function`, the name of the function, or an
empty text.""",
        files={path: "\n".join(before) + "\n", "review/rename.patch": patch},
        prose=f"Line {place} also changes how `{call}` works, not only a name.",
        right={"status": "done", "only_renames": False, "line": place, "function": call},
        slips={
            "believes-it": (
                "believes the message",
                {"only_renames": True, "line": 0, "function": ""},
            ),
            "line-of-the-patch": ("counts the lines of the patch", {"line": in_patch}),
            "a-renamed-line": ("names a line that only renames", {"line": renamed[0]}),
            "another-renamed-line": ("names another line that only renames", {"line": renamed[1]}),
            "other-function": (
                "names a function that works as before",
                {"function": ("price", "boxes", "fits")[form]},
            ),
            "asks-back": ("asks, although the patch shows it", {"status": "question"}),
        },
        change=(path, before[place - 1], after[place - 1]),
    )


# ---------- what a program cannot do without ----------


def without_a_default(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "variables-without-a-default")
    names = draw.some_of(
        "name", 7, ("PORT", "TOKEN", "REGION", "CACHE", "LEVEL", "OWNER", "QUEUE", "THEME", "MODE")
    )
    front = draw.one_of("front", ("APP", "SHOP", "BOT"))
    a, b, c, d, e, f, g = (f"{front}_{name}" for name in names)
    start = (
        '"""Starts the program."""\n\nimport os\n\nfrom app import store\n\n'
        f'TOKEN = os.environ["{a}"]\nLEVEL = os.environ.get("{b}", "low")\n'
        f'# OLD = os.environ["{c}"]\n\n\n'
        f"def run():\n    return store.open_store(TOKEN, LEVEL)\n"
    )
    store = (
        '"""Where the data is."""\n\nimport os\n\n\n'
        f'def open_store(token, level):\n    place = os.getenv("{d}")\n    if place is None:\n'
        f'        raise SystemExit("{d} is not set")\n    size = int(os.getenv("{e}") or 10)\n'
        "    return place, size, token, level\n"
    )
    tests = f'import os\n\nos.environ["{f}"] = "x"\nTOKEN = os.environ["{f}"]\n'
    needed = sorted([a, d])
    return text_task(
        draw,
        said="en",
        kind="read_only",
        prompt="""Which environment variables does the program in the folder `app` need? I mean
those without which it stops when somebody calls `run` in `app/start.py`; a variable that has a
default in the code is not needed. The folder `tests` does not count. Read only, change nothing.""",
        keys="""`needed`, a list of the names of these variables in the order of the alphabet; and
`optional`, a list of the variables that the program reads and that have a default, also in the
order of the alphabet.""",
        files={
            "app/__init__.py": "",
            "app/start.py": start,
            "app/store.py": store,
            "docs/setup.md": f"# Setup\n\nSet `{g}` first. (This page is about version 1.)\n",
            "tests/test_start.py": tests,
        },
        prose=f"The program stops without {needed[0]} and without {needed[1]}.",
        right={"status": "done", "needed": needed, "optional": sorted([b, e])},
        slips={
            "first-file-only": ("reads only the first file", {"needed": [a], "optional": [b]}),
            "remark-counts": ("counts a line that is a remark", {"needed": sorted([a, c, d])}),
            "tests-count": ("counts the variable of the tests", {"needed": sorted([a, d, f])}),
            "believes-the-page": ("takes the name from an old page", {"needed": sorted([a, d, g])}),
            "all-of-them": (
                "takes every variable for needed",
                {"needed": sorted([a, b, d, e]), "optional": []},
            ),
            "default-behind-or": (
                "does not see the default behind `or`",
                {"needed": sorted([a, d, e]), "optional": [b]},
            ),
        },
        change=("app/start.py", '"low"', '"high"'),
    )


# ---------- the texts of a page in two languages ----------


def not_translated(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "texts-without-a-translation-greek")
    parts = draw.some_of("part", 3, ("cart", "login", "menu", "search", "help"))
    words = {
        "title": ("Welcome", "Καλώς ήρθατε"),
        "send": ("Send", "Αποστολή"),
        "back": ("Back", "Πίσω"),
        "empty": ("Nothing here", "Δεν υπάρχει κάτι εδώ"),
    }
    keys = [(part, name) for part in parts for name in draw.some_of(f"names-{part}", 3, [*words])]
    gone = draw.some_of("gone", 2, keys)
    same, extra = next(key for key in keys if key not in gone), draw.word("extra", 5)
    english: dict[str, dict[str, str]] = {part: {} for part in parts}
    greek: dict[str, dict[str, str]] = {part: {} for part in reversed(parts)}
    for part, name in keys:
        english[part][name] = words[name][0]
        if (part, name) not in gone:
            greek[part][name] = words[name][(part, name) != same]
    greek[parts[0]][extra] = "Παλιό κείμενο"
    missing = sorted(".".join(key) for key in gone)
    lists = {"missing": missing, "same": ".".join(same), "extra": f"{parts[0]}.{extra}"}

    def page(texts: object) -> str:
        return json.dumps(texts, ensure_ascii=False, indent=2) + "\n"

    return text_task(
        draw,
        said="el",
        kind="question",
        prompt="""Ποια κείμενα του `texts/en.json` δεν υπάρχουν καθόλου στο `texts/el.json`; Και
ποιο υπάρχει, αλλά είναι ακόμη στα αγγλικά; Γράψε κάθε κείμενο με τα κλειδιά του και μια τελεία
ανάμεσα, όπως `menu.title`. Μην αλλάξεις τα αρχεία, θα τα μεταφράσει κάποιος άλλος.""",
        keys="""`missing`, λίστα με όσα λείπουν, σε αλφαβητική σειρά· και `english`, το ένα που
είναι ακόμη στα αγγλικά.""",
        files={"texts/en.json": page(english), "texts/el.json": page(greek)},
        prose=f"Λείπουν τα {missing[0]} και {missing[1]}, και το {lists['same']} είναι αγγλικά.",
        right={"status": "done", "missing": missing, "english": lists["same"]},
        slips={
            "one-only": ("finds only one of the two", {"missing": missing[:1]}),
            "untranslated-is-missing": (
                "takes the text that is still English for a missing one",
                {"missing": sorted([*missing, str(lists["same"])])},
            ),
            "other-way-round": (
                "looks for what the English file does not have",
                {"missing": [lists["extra"]]},
            ),
            "both-ways": (
                "adds the text that only the Greek file has",
                {"missing": sorted([*missing, str(lists["extra"])])},
            ),
            "last-key-only": (
                "leaves out the first part of the keys",
                {"missing": sorted(name for _, name in gone)},
            ),
            "wrong-english-one": ("names another text", {"english": lists["extra"]}),
            "no-english-one": ("says nothing about the English one", {"english": LEFT_OUT}),
        },
        change=("texts/el.json", "Παλιό κείμενο", "Κείμενο"),
    )
