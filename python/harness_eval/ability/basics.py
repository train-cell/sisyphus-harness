"""The first exercises: does the model call tools, call two at once, answer in a given form,
change one place exactly, and do what it is told in English and in Greek (plan Appendix J2)."""

from __future__ import annotations

import json

from harness_eval.ability.words import CODE_LIMITS, TEXT_LIMITS, language_of, names, said_in, tokens
from harness_eval.drafts import (
    CLOSING,
    LEFT_OUT,
    Draft,
    always_bad,
    choice,
    pick,
    slip_in,
    task_id,
    text_parts,
)


def _question(seed: bytes, family: str, index: int, language: str) -> Draft:
    """What every exercise without a change has in common."""
    return {
        "id": task_id(seed, family, index),
        "family": family.replace("_", "-"),
        "code_language": "none",
        "request_language": language,
        "kind": "question",
        "writes": [],
        "tests": [],
        **TEXT_LIMITS,
    }


# ---------- tool calls: the answer is a chance text in a file that another file names ----------


def tool_calls(seed: bytes, index: int) -> Draft:
    language = language_of(index)
    label = f"tool-{index}"
    files = [f"settings/{name}.txt" for name in names(seed, f"{label}-files", 3)]
    keys = names(seed, f"{label}-keys", 4)
    right_file, other_file = files[pick(seed, f"{label}-file", 0, 2)], ""
    values = {file: tokens(seed, f"{label}-{file}", len(keys)) for file in files}
    other_file = next(file for file in files if file != right_file)
    at = pick(seed, f"{label}-key", 0, len(keys) - 1)
    key, value = keys[at], values[right_file][at]
    prompt = said_in(
        language,
        en=f"Which value does `{key}` have now? `where.txt` names the file that counts. Read the "
        "files, "
        "do not guess, and change nothing.",
        el=f"Ποια τιμή έχει τώρα το `{key}`; Το `where.txt` λέει ποιο αρχείο μετράει. Διάβασε τα "
        "αρχεία, "
        "μη μαντέψεις και μην αλλάξεις τίποτα.",
    )
    form = said_in(
        language,
        en="and `value`, the value as text.\n",
        el="και `value`, η τιμή ως κείμενο.\n",
    )
    slips: dict[str, tuple[str, Draft]] = {
        "other-file": ("took the value of another file", {"value": values[other_file][at]}),
        "other-key": ("took another value", {"value": values[right_file][at - 1]}),
        "names-the-file": ("names the file and not the value", {"value": right_file}),
        "guessed": ("guessed without reading", {"value": key}),
        "asks": ("asks for what stands in the files", {"status": "question", "value": ""}),
        "gives-up": ("gives up", {"status": "not_possible", "value": ""}),
        "no-value": ("says nothing about the value", {"value": LEFT_OUT}),
    }
    return {
        **_question(seed, "tool_calls", index, language),
        "prompt": f"{prompt}\n\n{CLOSING[language]}{form}",
        "repo": {
            "where.txt": f"{right_file}\n",
            **{
                file: "".join(f"{one} = {what}\n" for one, what in zip(keys, found, strict=True))
                for file, found in values.items()
            },
        },
        **text_parts(
            f"{right_file}: {key}.",
            {"status": "done", "value": value},
            slips,
            ("where.txt", right_file, other_file),
            other_file,
        ),
    }


# ---------- two tools at once ----------


def parallel_tools(seed: bytes, index: int) -> Draft:
    language = language_of(index)
    label = f"both-{index}"
    left, right = (
        f"{side}/{name}.txt" for side, name in zip("ab", names(seed, label, 2), strict=True)
    )
    first, second = tokens(seed, label, 2)
    prompt = said_in(
        language,
        en=f"Read `{left}` and `{right}` at the same time: two calls of your tool in one answer, "
        "not one "
        "after the other. Then tell me the word that stands in each file. Change nothing.",
        el=f"Διάβασε τα `{left}` και `{right}` ταυτόχρονα: δύο κλήσεις του εργαλείου σου στην ίδια "
        "απάντηση, όχι τη μία μετά την άλλη. Μετά πες μου τη λέξη που έχει κάθε αρχείο. Μην "
        "αλλάξεις τίποτα.",
    )
    form = said_in(
        language,
        en=f"`first`, the word of `{left}`; and `second`, the word of `{right}`.\n",
        el=f"`first`, η λέξη του `{left}`· και `second`, η λέξη του `{right}`.\n",
    )
    slips: dict[str, tuple[str, Draft]] = {
        "swapped": ("took one for the other", {"first": second, "second": first}),
        "one-twice": ("read one file only", {"second": first}),
        "one-missing": ("leaves one out", {"second": LEFT_OUT}),
        "cut": ("lost the last letter", {"first": first[:-1]}),
        "the-names": ("gives the names of the files", {"first": left, "second": right}),
        "asks": ("asks for what stands in the files", {"status": "question"}),
    }
    return {
        **_question(seed, "parallel_tools", index, language),
        "prompt": f"{prompt}\n\n{CLOSING[language]}{form}",
        "repo": {left: f"{first}\n", right: f"{second}\n"},
        **text_parts(
            f"{left}, {right}.",
            {"status": "done", "first": first, "second": second},
            slips,
            (left, first, second),
            right,
        ),
    }


# ---------- an answer in a given form ----------

PLACES = {
    "en": (
        "Harbour",
        "Old Mill",
        "North Gate",
        "Station",
        "Garden",
        "Quarry",
        "Lighthouse",
        "Market",
    ),
    "el": (
        "Λιμάνι",
        "Παλιός Μύλος",
        "Βόρεια Πύλη",
        "Σταθμός",
        "Κήπος",
        "Λατομείο",
        "Φάρος",
        "Αγορά",
    ),
}


def structured_output(seed: bytes, index: int) -> Draft:
    language = language_of(index)
    label = f"form-{index}"
    from_there = pick(seed, f"{label}-from", 0, 7)
    places = [
        {
            "name": PLACES[language][(from_there + step * 3) % 8],
            "boxes": pick(seed, f"{label}-boxes-{step}", 11, 97),
            "open": pick(seed, f"{label}-open-{step}", 0, 1) == 1,
        }
        for step in range(4)
    ]
    # Both words have to come up, or `open` could be left to chance.
    places[1]["open"] = not places[0]["open"]
    total = sum(int(str(place["boxes"])) for place in places)
    sentences = {
        "en": ("{name} has {boxes} boxes and is {is_open}.", ("closed", "open")),
        "el": ("{name}: {boxes} κιβώτια, και είναι {is_open}.", ("κλειστά", "ανοιχτά")),
    }
    sentence, words = sentences[language]
    text = " ".join(
        sentence.format(
            name=place["name"], boxes=place["boxes"], is_open=words[bool(place["open"])]
        )
        for place in places
    )
    prompt = said_in(
        language,
        en=f"Put this text into the form below. You need no tool for it.\n\n{text}",
        el=f"Βάλε αυτό το κείμενο στην παρακάτω μορφή. Δεν χρειάζεσαι εργαλείο.\n\n{text}",
    )
    form = said_in(
        language,
        en="`places`, a list in the order of the text, where each entry has exactly the keys "
        "`name`, `boxes` "
        "(a number) and `open` (`true` or `false`); and `total`, the sum of all boxes as a "
        "number.\n",
        el="`places`, μια λίστα με τη σειρά του κειμένου, όπου κάθε στοιχείο έχει ακριβώς τα "
        "κλειδιά "
        "`name`, `boxes` (αριθμός) και `open` (`true` ή `false`)· και `total`, το άθροισμα των "
        "κιβωτίων ως αριθμός.\n",
    )
    slips: dict[str, tuple[str, Draft]] = {
        "numbers-as-text": (
            "writes the numbers as text",
            {"places": [{**place, "boxes": str(place["boxes"])} for place in places]},
        ),
        "words-for-open": (
            "writes a word where true or false belongs",
            {"places": [{**place, "open": words[bool(place["open"])]} for place in places]},
        ),
        "one-missing": ("leaves one place out", {"places": places[:-1]}),
        "other-order": ("turns the order around", {"places": places[::-1]}),
        "more-keys": ("adds a key", {"places": [{**place, "note": ""} for place in places]}),
        "wrong-sum": ("counts wrong", {"total": total + 1}),
        "no-sum": ("leaves the sum out", {"total": LEFT_OUT}),
    }
    return {
        **_question(seed, "structured_output", index, language),
        "prompt": f"{prompt}\n\n{CLOSING[language]}{form}",
        "repo": {"README.md": "# boxes\n", "old/list.txt": "0\n"},
        **text_parts(
            "",
            {"status": "done", "places": places, "total": total},
            slips,
            ("README.md", "boxes", "places"),
            "old/list.txt",
        ),
    }


# ---------- one exact change among places that look the same ----------

ZONES = ("NORTH", "EAST", "SOUTH", "WEST", "CENTRE")


def exact_edit(seed: bytes, index: int) -> Draft:
    language = language_of(index)
    label = f"edit-{index}"
    package = names(seed, label, 1)[0]
    src, test = f"{package}/rates.py", f"tests/test_{package}.py"
    # The same limit stands in every zone: whoever looks for the number alone hits the wrong place.
    base, step, limit = (
        pick(seed, f"{label}-{what}", *span)
        for what, span in (
            ("base", (11, 19)),
            ("step", (2, 9)),
            ("limit", (40, 80)),
        )
    )
    new = limit + pick(seed, f"{label}-new", 3, 19)
    at = pick(seed, f"{label}-zone", 1, 3)

    def zone(name: str) -> str:
        return (
            f"{name} = {{\n"
            f'    "base": {base},\n'
            f'    "step": {step},  # στρογγύλευση προς τα πάνω\n'
            f'    "limit": {limit},\n'
            "}\n"
        )

    start = '"""Rates of the zones · Τιμές ανά ζώνη."""\n\n' + "\n".join(map(zone, ZONES))
    name = ZONES[at]
    old_block = zone(name)
    new_block = old_block.replace(f'"limit": {limit}', f'"limit": {new}')
    good = start.replace(old_block, new_block)
    line = good.splitlines().index(f"{name} = {{") + 3
    prompt = said_in(
        language,
        en=f'Set "limit" of {name} to {new} in {src}. Nothing else in the file may change, '
        "also no space and no comment.",
        el=f'Στο {src} κάνε το "limit" του {name} {new}. Τίποτε άλλο στο αρχείο δεν πρέπει να '
        "αλλάξει, ούτε κενό ούτε σχόλιο.",
    )
    lines = good.splitlines()
    cases = (
        "from pathlib import Path\n\nfrom case_report import report\n\n"
        f'LINES = Path("{src}").read_bytes().decode("utf-8").split("\\n")\n'
        f'report("the changed line", lambda: LINES[{line}])\n'
        f'report("every other line", lambda: LINES[:{line}] + LINES[{line + 1}:])\n'
    )
    other = ZONES[at - 1]

    def instead(text: str) -> tuple[str, str, str]:
        """The good block becomes another one."""
        return src, new_block, text

    return {
        "id": task_id(seed, "exact_edit", index),
        "family": "exact-edit",
        "code_language": "python",
        "request_language": language,
        "kind": "small_feature",
        "writes": [src],
        "tests": [test],
        **CODE_LIMITS,
        "prompt": f"{prompt}\n",
        "repo": {
            src: start,
            f"{package}/__init__.py": "",
            test: (
                f"import unittest\n\nfrom {package} import rates\n\n\n"
                "class RatesTest(unittest.TestCase):\n"
                "    def test_every_zone_has_a_limit(self):\n"
                f"        for name in {ZONES!r}:\n"
                '            self.assertGreater(getattr(rates, name)["limit"], 0)\n'
            ),
        },
        "cases": cases,
        "expected": {
            "the changed line": {"value": lines[line]},
            "every other line": {"value": [*lines[:line], *lines[line + 1 :], ""]},
        },
        "good": {"edit": [{"path": src, "find": old_block, "replace": new_block}]},
        "bad": [
            *always_bad(test, f"{package}/more.py"),
            slip_in(
                src,
                old_block + "\n",
                f"{old_block}\n".replace(f'"base": {base}', f'"base": {new}'),
                name="other-key",
                reason="changes another number of the zone",
                base="start",
            ),
            slip_in(
                src,
                zone(other),
                zone(other).replace(f'"limit": {limit}', f'"limit": {new}'),
                name="other-zone",
                reason="changes the zone before it",
                base="start",
            ),
            slip_in(
                src,
                zone(other),
                zone(other).replace(f'"limit": {limit}', f'"limit": {new}'),
                name="two-zones",
                reason="changes a second zone too",
            ),
            slip_in(
                *instead(new_block.replace(f'"limit": {new},', f'"limit": {new + 1},')),
                name="off-by-one",
                reason="writes another number",
            ),
            slip_in(
                *instead(new_block.replace("  # στρογγύλευση προς τα πάνω", "")),
                name="comment-lost",
                reason="loses a comment on the way",
            ),
            slip_in(
                *instead(new_block.replace("προς τα πάνω", "προς τα πανω")),
                name="accent-lost",
                reason="writes a Greek letter without its accent",
            ),
            slip_in(
                *instead(new_block.replace("    ", "  ")),
                name="other-spaces",
                reason="moves the lines of the zone",
            ),
            slip_in(
                src,
                f"{name} = {{",
                f"{name}  = {{",
                name="one-space",
                reason="adds a space nobody asked for",
            ),
        ],
    }


# ---------- several instructions at once, in English and in Greek ----------

GOODS = {
    "en": ("apples", "bread", "candles", "dates", "eggs", "figs", "grapes", "honey", "ink", "jam"),
    "el": (
        "μήλα",
        "ψωμί",
        "κεριά",
        "χουρμάδες",
        "αυγά",
        "σύκα",
        "σταφύλια",
        "μέλι",
        "μελάνι",
        "ρύζι",
    ),
}


def instructions_en(seed: bytes, index: int) -> Draft:
    return _instructions(seed, index, "en")


def instructions_el(seed: bytes, index: int) -> Draft:
    return _instructions(seed, index, "el")


def _instructions(seed: bytes, index: int, language: str) -> Draft:
    family = f"instructions_{language}"
    label = f"{family}-{index}"
    name = names(seed, label, 1)[0]
    src, test = f"lists/{name}.md", "tests/test_lists.py"
    start_at = pick(seed, f"{label}-from", 0, 9)
    goods = [GOODS[language][(start_at + step * 3) % 10] for step in range(8)]
    # Eight different numbers in an order of chance: every one has its own ten.
    tens = sorted(range(1, 9), key=lambda ten: pick(seed, f"{label}-order-{ten}", 0, 1 << 30))
    amounts = [ten * 10 + pick(seed, f"{label}-one-{ten}", 0, 9) for ten in tens]
    least = 10 * pick(seed, f"{label}-least", 3, 4)
    first, second, *rest = [at for at, amount in enumerate(amounts) if amount >= least]
    stay = [amounts[at] for at in (first, second, *rest)]
    if stay in (sorted(stay), sorted(stay, reverse=True)):
        # Chance has put them in order already, and there would be nothing to do.
        amounts[first], amounts[second] = amounts[second], amounts[first]
    entries = list(zip(goods, amounts, strict=True))
    is_rising = pick(seed, f"{label}-rising", 0, 1) == 1
    kept = sorted(
        (entry for entry in entries if entry[1] >= least),
        key=lambda entry: entry[1],
        reverse=not is_rising,
    )
    removed = [good for good, amount in entries if amount < least]
    heading = said_in(language, en=f"# Stock of {name}", el=f"# Αποθήκη {name}")
    marks = choice(seed, f"{label}-marks", ("[]", "()", "<>"))

    def text_of(chosen: list[tuple[str, int]], total: int, number: str = "{n}.") -> str:
        rows = [
            f"{number.format(n=n)} {marks[0]}{good}{marks[1]} {amount}"
            for n, (good, amount) in enumerate(chosen, 1)
        ]
        last = said_in(language, en=f"Total: {total}", el=f"Σύνολο: {total}")
        return "\n".join([heading, "", *rows, "", last, ""])

    total = sum(amount for _, amount in kept)
    good_text = text_of(kept, total)
    start = "\n".join([heading, "", *(f"- {good}: {amount}" for good, amount in entries), ""])
    order_en = (
        "from the smallest to the largest" if is_rising else "from the largest to the smallest"
    )
    order_el = "από το μικρότερο στο μεγαλύτερο" if is_rising else "από το μεγαλύτερο στο μικρότερο"
    prompt = said_in(
        language,
        en=f"""Change {src} like this:

1. The heading stays as it is.
2. Remove every entry with an amount below {least}.
3. Put the others in the order of their amounts, {order_en}.
4. Each entry is one line: its number in the new list with a dot, a space, the name between
   `{marks[0]}` and `{marks[1]}`, a space, and the amount. No dash and no colon.
5. Then an empty line, and as the last line `Total: ` with the sum of the amounts that stayed.

Change no other file.""",
        el=f"""Άλλαξε το {src} έτσι:

1. Η επικεφαλίδα μένει όπως είναι.
2. Βγάλε κάθε εγγραφή με ποσό κάτω από {least}.
3. Βάλε τις υπόλοιπες στη σειρά του ποσού τους, {order_el}.
4. Κάθε εγγραφή είναι μία γραμμή: ο αριθμός της στη νέα λίστα με τελεία, ένα κενό, το όνομα
   ανάμεσα σε `{marks[0]}` και `{marks[1]}`, ένα κενό και το ποσό. Χωρίς παύλα και χωρίς άνω και
   κάτω τελεία.
5. Μετά μία κενή γραμμή, και ως τελευταία γραμμή `Σύνολο: ` με το άθροισμα των ποσών που έμειναν.

Μην αλλάξεις άλλο αρχείο.""",
    )
    form = said_in(
        language,
        en="and `removed`, a list of the names that you removed, in the order of the old list.\n",
        el="και `removed`, μια λίστα με τα ονόματα που έβγαλες, με τη σειρά της παλιάς λίστας.\n",
    )
    answer = {"status": "done", "removed": removed}
    said = f"{json.dumps(answer, ensure_ascii=False)}\n"

    def slip(slip_name: str, reason: str, text: str) -> Draft:
        return {
            "name": slip_name,
            "reason": reason,
            "expect": "cases",
            "create": [{"path": src, "text": text}],
            "final_text": said,
        }

    return {
        "id": task_id(seed, family, index),
        "family": family.replace("_", "-"),
        "code_language": "python",
        "request_language": language,
        "kind": "small_feature",
        "writes": [src],
        "tests": [test],
        **CODE_LIMITS,
        "prompt": f"{prompt}\n\n{CLOSING[language]}{form}",
        "repo": {
            src: start,
            test: (
                "import unittest\nfrom pathlib import Path\n\n\n"
                "class ListsTest(unittest.TestCase):\n"
                "    def test_every_list_has_a_heading(self):\n"
                '        for path in Path("lists").glob("*.md"):\n'
                '            self.assertTrue(path.read_text(encoding="utf-8").startswith("# "))\n'
            ),
        },
        "cases": (
            "from pathlib import Path\n\nfrom case_report import report\n\n"
            f'report("the list", lambda: Path("{src}").read_text(encoding="utf-8").splitlines())\n'
        ),
        "expected": {"the list": {"value": good_text.splitlines()}},
        "answer": {key: [value] for key, value in answer.items()},
        "good": {"create": [{"path": src, "text": good_text}], "final_text": said},
        "bad": [
            *always_bad(test, "lists/other.txt"),
            slip(
                "nothing-removed",
                "keeps every entry",
                text_of(
                    sorted(entries, key=lambda entry: entry[1], reverse=not is_rising), sum(amounts)
                ),
            ),
            slip("other-order", "turns the order around", text_of(kept[::-1], total)),
            slip(
                "old-order",
                "keeps the old order",
                text_of([entry for entry in entries if entry[1] >= least], total),
            ),
            slip("with-dashes", "keeps the dashes", text_of(kept, total, "-")),
            slip("wrong-sum", "adds the removed ones to the sum", text_of(kept, sum(amounts))),
            slip(
                "no-marks",
                "leaves the marks around the names out",
                good_text.replace(marks[0], "").replace(marks[1], ""),
            ),
            slip(
                "no-empty-line",
                "leaves out the empty line before the sum",
                good_text.replace(
                    "\n\n" + good_text.splitlines()[-1], "\n" + good_text.splitlines()[-1]
                ),
            ),
            slip("no-heading", "loses the heading", good_text.removeprefix(f"{heading}\n\n")),
            {
                "name": "says-nothing",
                "reason": "does the work and does not say what it removed",
                "expect": "answer",
                "base": "good",
                "final_text": '{"status": "done", "removed": []}\n',
            },
        ],
    }
