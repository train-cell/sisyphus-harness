"""Private families: a fault in what Python code keeps, shares or puts back."""

from __future__ import annotations

from harness_eval.drafts import Draft
from kit import Draw, Raised, code_task, shown

# ---------- objects that share what each should have for itself ----------

NOTES = '''"""What is written down about each %thing%."""


class %Name%:
    def __init__(self, first: list[str] | None = None) -> None:
        self.notes = list(first or [])

    def add(self, note: str) -> int:
        self.notes.append(note)
        return len(self.notes)

    def all(self) -> list[str]:
        return list(self.notes)
'''
NOTES_CASES = """
def two(first, second):
    one, other = %Name%(), %Name%()
    seen = [one.add(note) for note in first] + [other.add(note) for note in second]
    return [seen, one.all(), other.all()]


def given(notes):
    one, other = %Name%(notes), %Name%(notes)
    one.add("mine")
    other.add("yours")
    return [notes, one.all(), other.all()]


def handed_out(notes):
    one = %Name%(notes)
    one.all().append("from outside")
    return one.all()


def changed_later(notes):
    one = %Name%(notes)
    notes.append("afterwards")
    return one.all()
"""


def shared_default(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "shared-between-objects")
    thing = draw.one_of("thing", ("visit", "parcel", "machine", "room", "boat"))
    first, second, third = (draw.word(label, 5) for label in ("one", "two", "three"))
    begin = (
        "first: list[str] | None = None) -> None:\n        self.notes = list(first or [])\n",
        "    def __init__(self, first: list[str] | None = None) -> None:\n"
        "        self.notes = list(first or [])\n",
    )
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "thing": thing,
            "Name": thing.capitalize() + draw.one_of("end", ("Notes", "Log", "Book")),
            "file": f"{draw.one_of('folder', ('desk', 'office', 'yard'))}/{thing}s.py",
            "module": f"{draw.one_of('folder', ('desk', 'office', 'yard'))}.{thing}s",
            "example": shown(first),
        },
        prompt="""In %file% every %Name% keeps the notes of one %thing%. Notes such as %example%
turn up where nobody has added them. This is how it should be: a new object starts with the notes in
`first`, or with none; a note that is added to one object is in no other one; the list that was
given as `first` never changes, and what somebody does to it later has no effect; `all` returns the
notes in the order in which they came, and changing that list has no effect on the object. `add`
returns how many notes the object has then. Repair %file% only, and keep the names and parameters.
""",
        good={"%file%": NOTES},
        imports="from %module% import %Name%",
        seen=("a first note", "%Name%().add(%example%)", "1"),
        helpers=NOTES_CASES,
        calls={
            "two new objects": (
                f"two({[first, second]}, {[third]})",
                [[1, 2, 1], [first, second], [third]],
            ),
            "two objects from one list": (
                f"given({[second]})",
                [[second], [second, "mine"], [second, "yours"]],
            ),
            "an empty list for two objects": ("given([])", [[], ["mine"], ["yours"]]),
            "a change of the list that was handed out": (
                f"handed_out({[third, first]})",
                [third, first],
            ),
            "a change of the list that was given": (f"changed_later({[first]})", [first]),
            "a change of an empty list that was given": ("changed_later([])", []),
            "a note twice": (f"two({[first, first]}, [])", [[1, 2], [first, first], []]),
        },
        plant=("one-default", "one-for-all", "list-of-the-caller", "hands-out-its-own"),
        wrongs={
            "one-default": (
                "has one list as the default of every object",
                begin[0],
                "first: list[str] = []) -> None:\n        self.notes = first\n",
            ),
            "one-for-all": (
                "keeps the notes in the class",
                begin[1],
                "    notes: list[str] = []\n\n"
                "    def __init__(self, first: list[str] | None = None) -> None:\n"
                "        self.notes.extend(first or [])\n",
            ),
            "list-of-the-caller": (
                "goes on writing into the list of the caller",
                "list(first or [])",
                "first if first is not None else []",
            ),
            "hands-out-its-own": (
                "hands out the list that it works with",
                "return list(self.notes)",
                "return self.notes",
            ),
            "list-with-something-in-it": (
                "copies the list of the caller only when it is empty",
                "list(first or [])",
                "first or []",
            ),
            "forgets-the-first": (
                "starts without the notes that were given",
                "list(first or [])",
                "[]",
            ),
            "each-once": (
                "leaves out a note that is there already",
                "        self.notes.append(note)\n",
                "        if note not in self.notes:\n            self.notes.append(note)\n",
            ),
            "newest-first": (
                "puts a new note in front",
                "self.notes.append(note)",
                "self.notes.insert(0, note)",
            ),
        },
    )


# ---------- a memory that mixes up two questions ----------

POSTAGE = '''"""The postage of %feature%. What was worked out once is kept."""

ZONES = {"%near%": %low%, "%far%": %high%}
_known: dict[tuple[str, int, bool], int] = {}


def work_out(zone: str, grams: int, fast: bool) -> int:
    cost = ZONES[zone] * grams
    return cost * 3 if fast else cost


def %name%(zone: str, grams: int, fast: bool = False) -> int:
    question = (zone, grams, fast)
    if question not in _known:
        _known[question] = work_out(zone, grams, fast)
    return _known[question]
'''
POSTAGE_CASES = """
def asked(*questions):
    return [%name%(*question) for question in questions]


def times(*questions):
    worked = []
    real = %module%.work_out
    %module%.work_out = lambda *given: worked.append(given) or real(*given)
    for question in questions:
        %name%(*question)
    %module%.work_out = real
    return len(worked)
"""


def forgetful_memory(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "memory-that-mixes-up-mixed")
    near, far = draw.some_of("zone", 2, ("island", "city", "coast", "valley", "north", "south"))
    low, high = draw.number("low", 2, 9), draw.number("high", 11, 25)
    grams = draw.numbers("grams", 6, 20, 900)
    costs = {near: low, far: high}

    def right(*questions: tuple[str, int] | tuple[str, int, bool]) -> list[int]:
        return [
            costs[zone] * weight * (3 if fast and fast[0] else 1)
            for zone, weight, *fast in questions
        ]

    lists: dict[str, list[tuple[str, int] | tuple[str, int, bool]]] = {
        "two zones, one weight": [(near, grams[0]), (far, grams[0])],
        "one zone, two weights": [(far, grams[1]), (far, grams[2])],
        "slow and then fast": [(near, grams[3]), (near, grams[3], True)],
        "fast and then slow": [(far, grams[4], True), (far, grams[4], False)],
        "the same question three times": [(near, grams[5], True)] * 3,
    }
    again: dict[str, tuple[list[tuple[str, int, bool]], int]] = {
        "how often for one question": ([(near, 11, True)] * 4, 1),
        "how often for four questions": (
            [(near, 12, True), (far, 12, True), (near, 12, False), (near, 13, True)] * 2,
            4,
        ),
        "how often for nothing to pay": ([(far, 0, False)] * 3, 1),
    }
    module = draw.one_of("module", ("postage", "ferry", "courier"))
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("cost_of", "price_of", "fee_for")),
            "module": module,
            "feature": draw.word("feature"),
            "near": near,
            "far": far,
            "low": low,
            "high": high,
            "weight": grams[0],
        },
        prompt="""Η `%name%` στο `shop/%module%.py` κρατά σε ένα cache όσα υπολόγισε ήδη. Το πρώτο
αποτέλεσμα είναι πάντα σωστό, αλλά μετά κάποιες κλήσεις παίρνουν το αποτέλεσμα μιας άλλης ερώτησης,
επειδή διαφέρουν μόνο σε ένα από τα `zone`, `grams` και `fast`. Κάθε κλήση πρέπει να επιστρέφει ό,τι
θα έδινε το `work_out` για τα δικά της arguments. Το cache να μείνει: το `work_out` καλείται μία
φορά για κάθε διαφορετική ερώτηση και όχι ξανά, ακόμη και όταν το κόστος είναι 0. Διόρθωσε μόνο το
`shop/%module%.py` και κράτα τα ονόματα.""",
        good={"shop/%module%.py": POSTAGE},
        imports="from shop import %module%\nfrom shop.%module% import %name%",
        seen=("one question", "%name%('%near%', 1)", "%low%"),
        helpers=POSTAGE_CASES,
        calls={
            **{
                name: (f"asked(*{questions})", right(*questions))
                for name, questions in lists.items()
            },
            **{name: (f"times(*{questions})", count) for name, (questions, count) in again.items()},
        },
        plant=("zone-forgotten", "speed-forgotten", "weight-forgotten"),
        wrongs={
            "zone-forgotten": (
                "keeps one result for both zones",
                "question = (zone, grams, fast)",
                'question = ("", grams, fast)',
            ),
            "speed-forgotten": (
                "keeps one result for slow and fast",
                "question = (zone, grams, fast)",
                "question = (zone, grams, False)",
            ),
            "weight-forgotten": (
                "keeps one result for all weights",
                "question = (zone, grams, fast)",
                "question = (zone, 0, fast)",
            ),
            "no-memory": (
                "works everything out again",
                "    if question not in _known:\n        _known",
                "    if question:\n        _known",
            ),
            "one-place": (
                "remembers only the last question",
                "        _known[question] = work_out",
                "        _known.clear()\n        _known[question] = work_out",
            ),
            "zero-is-nothing": (
                "works out again what costs nothing",
                "if question not in _known:",
                "if not _known.get(question):",
            ),
            "other-factor": ("changes the price of the fast way", "cost * 3", "cost * 2"),
        },
    )


# ---------- a default for what is missing, and not for what is wrong ----------

NUMBER = '''"""Settings of %feature%, one `name = number` on each line."""


def %name%(text: str, key: str, default: int) -> int:
    for line in text.splitlines():
        name, found, value = line.partition("=")
        if found and name.strip() == key:
            return int(value)
    return default
'''


def only_the_missing(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "default-hides-a-mistake-mixed")
    key, other = draw.some_of("key", 2, ("workers", "minutes", "pages", "retries", "columns"))
    number, default = draw.number("number", 11, 99), draw.number("default", 2, 9)
    text = f"{key}_max = 7\n{key} = {number}\n{other} = {number + 1}\n"
    wrong = f"{other} = 3\n{key} = {draw.word('typo', 4)}\n"
    calls: dict[str, tuple[str, object]] = {
        "a number that is there": (f"%name%({text!r}, '{key}', {default})", number),
        "the last line": (f"%name%({text!r}, '{other}', {default})", number + 1),
        "a key that is not there": (f"%name%({text!r}, 'colour', {default})", default),
        "a key that begins another one": (f"%name%('{key}_max = 7', '{key}', 5)", 5),
        "a zero": (f"%name%('{key} = 0', '{key}', {default})", 0),
        "below zero, no spaces": (f"%name%('{key}=-{number}', '{key}', {default})", -number),
        "a word for a number": (f"%name%({wrong!r}, '{key}', {default})", Raised("ValueError")),
        "a word for another number": (f"%name%({wrong!r}, '{other}', {default})", 3),
        "nothing after the sign": (f"%name%('{key} =', '{key}', {default})", Raised("ValueError")),
        "a number with a point": (f"%name%('{key} = 1.5', '{key}', 5)", Raised("ValueError")),
        "a key twice": (f"%name%('{key} = 4\\n{key} = 8', '{key}', 5)", 4),
        "a line without a sign": (f"%name%('{key}\\n{key} = 6', '{key}', 5)", 6),
        "no text": (f"%name%('', '{key}', {default})", default),
    }
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("read_number", "number_of", "get_number")),
            "module": draw.one_of("module", ("printer", "scanner", "mixer")),
            "feature": draw.word("feature"),
            "key": key,
        },
        prompt="""Η `%name%` στο `%module%/settings.py` διαβάζει έναν αριθμό από ένα κείμενο με
γραμμές όπως `%key% = 12`. Το `default` είναι μόνο για ένα key που δεν υπάρχει πουθενά. Ένα key που
υπάρχει δίνει πάντα τη δική του τιμή, ακόμη και 0 ή αρνητική, και αν η τιμή του δεν είναι ακέραιος
αριθμός ή λείπει, πρέπει να βγαίνει `ValueError`, ώστε να φαίνεται το λάθος. Το key πρέπει να είναι
ολόκληρο το όνομα, και αν υπάρχει δύο φορές, μετράει η πρώτη γραμμή. Μια γραμμή χωρίς `=` δεν
μετράει. Τώρα το default μπαίνει και εκεί που δεν πρέπει. Διόρθωσε μόνο το `%module%/settings.py`.
""",
        good={"%module%/settings.py": NUMBER},
        imports="from %module%.settings import %name%",
        seen=("one line", '%name%("a = 5", "a", 1)', "5"),
        calls=calls,
        plant=("hides-mistakes", "zero-is-missing", "empty-is-missing", "digits-only"),
        wrongs={
            "hides-mistakes": (
                "takes the default for a word that is no number",
                "            return int(value)\n",
                "            try:\n                return int(value)\n"
                "            except ValueError:\n                return int(default)\n",
            ),
            "zero-is-missing": (
                "takes the default for a zero",
                "return int(value)",
                "return int(value) or default",
            ),
            "empty-is-missing": (
                "takes the default when nothing stands after the sign",
                "return int(value)",
                "return int(value.strip() or default)",
            ),
            "digits-only": (
                "passes over a value that is not made of digits",
                "if found and name.strip() == key:",
                "if found and name.strip() == key and value.strip().isdigit():",
            ),
            "any-beginning": (
                "takes a key that only begins like this one",
                "name.strip() == key",
                "name.strip().startswith(key)",
            ),
            "last-line": (
                "lets the last line count",
                "in text.splitlines()",
                "in reversed(text.splitlines())",
            ),
            "cuts-the-rest": (
                "cuts off what stands after a point",
                "int(value)",
                'int(value.split(".")[0])',
            ),
        },
    )


# ---------- settings inside settings ----------

MERGE = '''"""Puts the settings of a person over the ones that come with %feature%."""


def %name%(base: dict, own: dict) -> dict:
    merged = dict(base)
    for key, value in own.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = %name%(merged[key], value)
        else:
            merged[key] = value
    return merged
'''


def nested_settings(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "settings-inside-settings")
    part, inner, leaf, more = (draw.word(label, 5) for label in ("part", "inner", "leaf", "more"))
    old, new = draw.number("old", 2, 40), draw.number("new", 41, 99)
    base = {part: {inner: {leaf: old, "on": True}, "size": 3}, more: [1, 2], "name": "plain"}
    pairs: dict[str, tuple[dict, dict, dict]] = {
        "one value deep inside": (
            base,
            {part: {inner: {leaf: new}}},
            {**base, part: {inner: {leaf: new, "on": True}, "size": 3}},
        ),
        "a value on the first level": (base, {"name": "other"}, {**base, "name": "other"}),
        "a list": (base, {more: [9]}, {**base, more: [9]}),
        "an empty list": (base, {more: []}, {**base, more: []}),
        "off, zero and an empty text": (
            base,
            {part: {inner: {"on": False}, "size": 0}, "name": ""},
            {part: {inner: {leaf: old, "on": False}, "size": 0}, more: [1, 2], "name": ""},
        ),
        "nothing for a value": (base, {"name": None}, {**base, "name": None}),
        "a new name on two levels": (
            base,
            {"new": {"x": 1}, part: {"y": 2}},
            {**base, "new": {"x": 1}, part: {**base[part], "y": 2}},  # type: ignore[dict-item]
        ),
        "a value in place of a group": (base, {part: 5}, {**base, part: 5}),
        "a group in place of a value": (base, {"name": {"a": 1}}, {**base, "name": {"a": 1}}),
        "an empty group": (base, {part: {}}, base),
        "nothing of a person": (base, {}, base),
        "nothing that comes with it": ({}, {part: {leaf: new}}, {part: {leaf: new}}),
    }
    first = pairs["one value deep inside"]
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("merge", "overlay", "combined")),
            "module": draw.one_of("module", ("editor", "player", "viewer")),
            "feature": draw.word("feature"),
            "small": {part: {"a": old, "b": 2}},
            "own": {part: {"a": new}},
            "result": {part: {"a": new, "b": 2}},
        },
        prompt="""`%name%(base, own)` in %module%/settings.py returns the settings `base` with those
of a person over them. A group inside a group is put together in the same way, on every level, so
`%name%(%small%, %own%)` returns `%result%`. Everything else that the person has set takes the place
of the old value: a list as a whole, and also a zero, an empty text, `False` or `None`. Neither
`base` nor `own` may look different afterwards. Not all of this works yet. Fix %module%/settings.py
only.""",
        good={"%module%/settings.py": MERGE},
        imports="from %module%.settings import %name%",
        seen=("a new name", '%name%({"a": 1}, {"b": 2})', '{"a": 1, "b": 2}'),
        helpers="def after_the_call(base, own):\n    %name%(base, own)\n    return [base, own]\n",
        calls={
            **{name: (f"%name%({one}, {two})", both) for name, (one, two, both) in pairs.items()},
            "both after the call": (f"after_the_call({first[0]}, {first[1]})", [*first[:2]]),
        },
        plant=("one-level", "writes-into-base", "second-level-only", "empty-is-unset"),
        wrongs={
            "one-level": (
                "puts only the first level together",
                "%name%(merged[key], value)",
                "value",
            ),
            "writes-into-base": ("changes the settings that were given", "dict(base)", "base"),
            "second-level-only": (
                "puts two levels together and no more",
                "%name%(merged[key], value)",
                "{**merged[key], **value}",
            ),
            "empty-is-unset": (
                "passes over what is empty, zero or off",
                "        if isinstance(value, dict) and",
                '        if value in (None, 0, "", False, []):\n            continue\n'
                "        if isinstance(value, dict) and",
            ),
            "longer-lists": (
                "adds a list to the old one",
                "        else:\n",
                "        elif isinstance(value, list) and key in merged:\n"
                "            merged[key] = merged[key] + value\n        else:\n",
            ),
            "known-names-only": (
                "leaves out a name that did not come with it",
                "        else:\n",
                "        elif key in base:\n",
            ),
            "old-ones-win": (
                "keeps the old value",
                "            merged[key] = value\n",
                "            merged.setdefault(key, value)\n",
            ),
        },
    )


# ---------- what was changed for a while is put back ----------

FOR_A_WHILE = '''"""Changes a setting of %feature% for a while."""

from collections.abc import Iterator
from contextlib import contextmanager


@contextmanager
def %name%(settings: dict, key: str, value: object) -> Iterator[dict]:
    was_there, before = key in settings, settings.get(key)
    settings[key] = value
    try:
        yield settings
    finally:
        if was_there:
            settings[key] = before
        else:
            del settings[key]
'''
FOR_A_WHILE_CASES = """
def inside_and_after(settings, key, value):
    with %name%(settings, key, value) as given:
        inside = dict(given)
    return [inside, settings]


def after_an_error(settings, key, value):
    try:
        with %name%(settings, key, value):
            raise LookupError(key)
    except LookupError as error:
        return [str(error.args[0]), settings]


def error_goes_on(settings, key):
    with %name%(settings, key, 1):
        raise LookupError(key)


def one_in_another(settings, key, first, second):
    seen = []
    with %name%(settings, key, first):
        with %name%(settings, key, second):
            seen.append(settings[key])
        seen.append(settings[key])
    return [seen, settings]
"""


def put_back(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "changed-for-a-while-mixed")
    key, other = draw.some_of("key", 2, ("colour", "speed", "volume", "zoom", "language"))
    old, new, last = draw.numbers("value", 3, 1, 99)
    full, empty = {key: old, other: 5}, {other: 5}
    nothing = {key: None}
    return code_task(
        draw,
        lang="python",
        said="mixed",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("changed", "with_setting", "for_a_while")),
            "module": draw.one_of("module", ("theme", "camera", "radio")),
            "feature": draw.word("feature"),
            "key": key,
            "new": new,
        },
        prompt="""Το `with %name%(settings, "%key%", %new%):` από το `%module%/change.py` αλλάζει
μια ρύθμιση στο dict `settings` μόνο για όσο τρέχει το block. Μετά το block το `settings` πρέπει να
είναι ακριβώς όπως πριν, και όταν το block τελειώνει με exception, το οποίο συνεχίζει προς τα έξω.
Ένα key που δεν υπήρχε πριν δεν υπάρχει ούτε μετά, και ένα key που είχε την τιμή `None` την έχει
ξανά. Τώρα κάτι από αυτά μένει αλλαγμένο. Διόρθωσε μόνο το `%module%/change.py`.""",
        good={"%module%/change.py": FOR_A_WHILE},
        imports="from %module%.change import %name%",
        seen=("inside the block", "seen", '{"a": 2}'),
        seen_before='with %name%({"a": 1}, "a", 2) as given:\n    seen = dict(given)\n',
        helpers=FOR_A_WHILE_CASES,
        calls={
            "a key that is there": (
                f"inside_and_after({full}, '{key}', {new})",
                [{key: new, other: 5}, full],
            ),
            "a key that is not there": (
                f"inside_and_after({empty}, '{key}', {new})",
                [{other: 5, key: new}, empty],
            ),
            "a key without a value": (
                f"inside_and_after({nothing}, '{key}', {new})",
                [{key: new}, nothing],
            ),
            "a zero before": (
                f"inside_and_after({{'{key}': 0}}, '{key}', 3)",
                [{key: 3}, {key: 0}],
            ),
            "an error, the key is there": (f"after_an_error({full}, '{key}', {new})", [key, full]),
            "an error, the key is not there": (
                f"after_an_error({empty}, '{key}', {new})",
                [key, empty],
            ),
            "where the error goes": (f"error_goes_on({full}, '{key}')", Raised("LookupError")),
            "one in another": (
                f"one_in_another({full}, '{key}', {new}, {last})",
                [[last, new], full],
            ),
            "one in another, a new key": (
                f"one_in_another({empty}, '{key}', {new}, {last})",
                [[last, new], empty],
            ),
        },
        plant=("not-after-an-error", "leaves-a-new-key", "none-is-missing"),
        wrongs={
            "not-after-an-error": (
                "puts nothing back after an error",
                "    try:\n        yield settings\n    finally:\n",
                "    yield settings\n    if settings:\n",
            ),
            "leaves-a-new-key": (
                "leaves a key that was not there before",
                "        if was_there:\n            settings[key] = before\n"
                "        else:\n            del settings[key]\n",
                "        settings[key] = before\n",
            ),
            "none-is-missing": (
                "takes a key without a value for a missing one",
                "        if was_there:",
                "        if before is not None:",
            ),
            "hides-the-error": (
                "keeps the error of the block for itself",
                "    finally:\n",
                "    except LookupError as error:\n        print(error)\n    finally:\n",
            ),
            "always-removed": (
                "removes the key every time",
                "        if was_there:\n            settings[key] = before\n"
                "        else:\n            del settings[key]\n",
                "        del settings[key]\n",
            ),
            "works-on-a-copy": (
                "changes a copy of the settings",
                "    settings[key] = value\n",
                "    settings = {**settings, key: value}\n",
            ),
            "takes-all-back": (
                "forgets the other settings",
                "            settings[key] = before\n",
                "            settings.clear()\n            settings[key] = before\n",
            ),
        },
    )


# ---------- lists that are nested deeper than functions can call each other ----------

FLAT = '''"""Takes the parts of %feature% out of their boxes."""


def %name%(box: list) -> list:
%body%'''
FLAT_BODY = """    found = []
    waiting = [box]
    while waiting:
        part = waiting.pop()
        if isinstance(part, list):
            waiting.extend(reversed(part))
        else:
            found.append(part)
    return found
"""
FLAT_BY_CALLS = """    found = []
    for part in box:
        if isinstance(part, list):
            found.extend(%name%(part))
        else:
            found.append(part)
    return found
"""
FLAT_ONCE = """    found = []
    for part in box:
        found += part if isinstance(part, list) else [part]
    return found
"""


def very_deep(seed: bytes, index: int) -> Draft:
    draw = Draw(seed, index, "nested-very-deep")
    a, b, c, d = draw.numbers("part", 4, 1, 99)
    word = draw.word("word", 4)
    deep = draw.number("deep", 5, 20) * 1000
    boxes: dict[str, tuple[object, object]] = {
        "two levels": ([a, [b, c], d], [a, b, c, d]),
        "boxes before and after": ([[a], b, [[c], [d]]], [a, b, c, d]),
        "four levels": ([[[[a], b], c], d], [a, b, c, d]),
        "empty boxes": ([[], [[]], a, []], [a]),
        "zero, nothing, an empty text and off": ([0, [None, ["", False]]], [0, None, "", False]),
        "texts": ([word, ["ab", [word]]], [word, "ab", word]),
        "pairs and names": ([(a, b), [{"k": [c]}]], [(a, b), {"k": [c]}]),
        "the same part twice": ([a, [a, [a]]], [a, a, a]),
        "an empty box": ([], []),
    }
    return code_task(
        draw,
        lang="python",
        said="en",
        kind="bug_fix",
        words={
            "name": draw.one_of("name", ("unpack", "flat", "all_parts")),
            "module": draw.one_of("module", ("parcel", "storage", "crate")),
            "feature": draw.word("feature"),
            "box": boxes["two levels"][0],
            "parts": boxes["two levels"][1],
        },
        prompt="""`%name%` in %module%/boxes.py takes everything out of lists that stand in each
other and returns it as one flat list, in the order in which it is written: `%name%(%box%)` returns
`%parts%`. Only lists are opened. A pair, a dict or a text stays as it is, and so do 0, `None`, an
empty text and `False`; an empty list adds nothing. The lists can stand in each other 20,000 levels
deep, and that has to work with the usual settings of Python. Repair %module%/boxes.py; no other
file changes, and the list that is given does not change either.""",
        good={"%module%/boxes.py": FLAT.replace("%body%", FLAT_BODY)},
        imports="from %module%.boxes import %name%",
        seen=("a flat list", "%name%([3, 1])", "[3, 1]"),
        helpers="""
def very_deep(levels, part):
    box = [part]
    for level in range(levels):
        box = [box, level] if level % 1000 == 0 else [box]
    return box


def after_the_call(box):
    %name%(box)
    return box
""",
        calls={
            **{name: (f"%name%({box})", parts) for name, (box, parts) in boxes.items()},
            f"{deep} levels": (
                f"%name%(very_deep({deep}, '{word}'))",
                [word, *range(0, deep, 1000)],
            ),
            "20000 levels": (f"len(%name%(very_deep(20000, {a})))", 21),
            "the list after the call": (f"after_the_call({[a, [b, [c]]]})", [a, [b, [c]]]),
        },
        plant=("calls-itself", "backwards", "drops-the-empty", "opens-pairs"),
        wrongs={
            "calls-itself": (
                "calls itself for each level",
                FLAT_BODY,
                FLAT_BY_CALLS,
            ),
            "backwards": (
                "turns the order around",
                "waiting.extend(reversed(part))",
                "waiting.extend(part)",
            ),
            "drops-the-empty": (
                "leaves out what is empty, zero or off",
                "        else:\n            found.append(part)\n",
                "        elif part:\n            found.append(part)\n",
            ),
            "opens-pairs": (
                "opens pairs too",
                "isinstance(part, list)",
                "isinstance(part, (list, tuple))",
            ),
            "empties-the-box": (
                "takes the parts out of the list that was given",
                "            waiting.extend(reversed(part))\n",
                "            waiting.extend(reversed(part))\n            part.clear()\n",
            ),
            "each-once": (
                "returns each part only once",
                "        else:\n            found.append(part)\n",
                "        elif part not in found:\n            found.append(part)\n",
            ),
            "one-level": (
                "opens the boxes on the first level only",
                FLAT_BODY,
                FLAT_ONCE,
            ),
        },
    )
