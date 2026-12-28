"""The ability guide states the numbers of policy/ability.json, in English and in Greek.

A level is a number too (0, 1 and 2), and so is the suite version (2). Every other number of the
guide must be a number of the policy, and every number of the policy must be in the guide. The
Greek guide has the same numbers as the English one, where a Greek decimal comma (0,5) counts as
the same number as 0.5.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from doc_check.blocks import find_blocks
from doc_check.commands import check_help
from doc_check.home import execute, new_home, remove_home

ROOT = Path(__file__).resolve().parents[4]
POLICY = ROOT / "policy" / "ability.json"
ENGLISH = ROOT / "docs" / "guides" / "ABILITY.md"
GREEK = ROOT / "docs" / "guides" / "ABILITY.el.md"
LEVELS = {0.0, 1.0, 2.0}
NUMBER = re.compile(r"(?<![\w.,])\d+(?:[.,]\d+)?(?![\w.,]\d)")
FENCE = re.compile(r"^```.*?^```\s*$", re.DOTALL | re.MULTILINE)
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)


def numbers_of(text: str) -> set[float]:
    """The numbers of the prose: no code block and no comment, decimal comma and point alike."""
    prose = COMMENT.sub("", FENCE.sub("", text))
    return {float(match.replace(",", ".")) for match in NUMBER.findall(prose)}


def policy_numbers() -> set[float]:
    policy = json.loads(POLICY.read_text(encoding="utf-8"))
    values = [
        float(policy["suite"]["version"]),
        policy["min_attempts"],
        policy["least_bound"],
        policy["unreported_version_days"],
        policy["counted_days"],
        policy["small_size"]["files"],
        policy["small_size"]["lines"],
        policy["in_a_row"]["model"],
        policy["in_a_row"]["all"],
        policy["daily"]["level_1"],
        policy["daily"]["level_2"],
    ]
    return {float(value) for value in values}


def test_the_english_guide_has_no_number_that_the_policy_does_not_have() -> None:
    found = numbers_of(ENGLISH.read_text(encoding="utf-8"))

    assert found - policy_numbers() - LEVELS == set()


def test_the_english_guide_has_every_number_of_the_policy() -> None:
    found = numbers_of(ENGLISH.read_text(encoding="utf-8"))

    assert policy_numbers() - found == set()


def test_the_greek_guide_has_the_same_numbers_as_the_english_one() -> None:
    english = numbers_of(ENGLISH.read_text(encoding="utf-8"))
    greek = numbers_of(GREEK.read_text(encoding="utf-8"))

    assert greek == english


ROW = re.compile(r"^\| `([\w.]+)` \| ([^|]+) \|", re.MULTILINE)


def test_each_number_of_the_policy_stands_where_it_belongs() -> None:
    """Three of its numbers are the same as another one, so a set of numbers does not tell them
    apart: the row says which one it is."""
    policy = json.loads(POLICY.read_text(encoding="utf-8"))
    size, row, day = policy["small_size"], policy["in_a_row"], policy["daily"]
    one, two = day["level_1"], day["level_2"]
    counted = policy["counted_days"]
    same = {
        "suite.version": policy["suite"]["version"],
        "min_attempts": str(policy["min_attempts"]),
        "unreported_version_days": str(policy["unreported_version_days"]),
        "counted_days": str(counted),
        "small": ", ".join(policy["small"]),
        "large": ", ".join(policy["large"]),
    }
    bound = str(policy["least_bound"])
    english = same | {
        "least_bound": bound,
        "small_size": f"{size['files']} files, {size['lines']} lines",
        "in_a_row": f"{row['model']} of one model, {row['all']} of all models",
        "daily": f"{one} at level 1, {two} at level 2",
    }
    greek = same | {
        "least_bound": bound.replace(".", ","),
        "small_size": f"{size['files']} αρχεία, {size['lines']} γραμμές",
        "in_a_row": f"{row['model']} από ένα μοντέλο, {row['all']} από όλα",
        "daily": f"{one} στο επίπεδο 1, {two} στο επίπεδο 2",
    }

    assert dict(ROW.findall(ENGLISH.read_text(encoding="utf-8"))) == english
    assert dict(ROW.findall(GREEK.read_text(encoding="utf-8"))) == greek
    assert f"of the last {counted} days" in words_of(ENGLISH)
    assert f"των τελευταίων {counted} ημερών" in words_of(GREEK)
    assert f"{two} in all, and at most {one} by models of level 1" in words_of(ENGLISH)
    assert f"{two} συνολικά, και το πολύ {one} από μοντέλα με επίπεδο 1" in words_of(GREEK)


def test_every_command_line_of_the_ability_guides_is_in_the_real_help() -> None:
    """A characterization test: the runner's command check, over the two guides, on the real CLI."""
    program = ["node", str(ROOT / "packages" / "cli" / "src" / "bin.ts")]
    home = new_home(ROOT / ".cache" / "check")
    problems: list[str] = []
    try:
        for path in (ENGLISH, GREEK):
            blocks, _ = find_blocks(str(path), path.read_text(encoding="utf-8"))
            problems += [
                problem
                for block in blocks
                if block.kind == "help"
                for problem in check_help(block.body, program, home)
            ]
    finally:
        remove_home(home)
    assert problems == []


# ---------- what a reader must not miss (R55 to R57) ----------

LEVEL_ROW = re.compile(r"^\| \*\*(\d) · [^|]+\| [^|]+ \| ([^|]+) \|$", re.MULTILINE)
IN_WORDS = {3: ("three", "τρεις"), 5: ("five", "πέντε")}


def words_of(path: Path) -> str:
    """The text without line ends and without the marks for bold letters."""
    return " ".join(path.read_text(encoding="utf-8").replace("**", "").split())


def help_of(*command: str) -> str:
    program = ["node", str(ROOT / "packages" / "cli" / "src" / "bin.ts"), *command, "--help"]
    home = new_home(ROOT / ".cache" / "check")
    try:
        done = execute(program, home, timeout=60)
    finally:
        remove_home(home)
    assert done.exit_code == 0, done.output
    return " ".join(done.output.split())


def test_the_levels_say_what_each_one_may_change_and_what_no_level_replaces() -> None:
    """A ring stands in the row of the level that the policy asks of its authors."""
    policy = json.loads((ROOT / "policy" / "promotion.json").read_text(encoding="utf-8"))
    needed = {ring: str(rules["author_level"]) for ring, rules in policy["rings"].items()}
    names = {"ring_2a": ("2A", "2Α"), "ring_2b": ("2B", "2Β"), "ring_1": ("Ring 1", "Δακτύλιο 1")}
    assert set(needed) == set(names)

    for column, path in enumerate((ENGLISH, GREEK)):
        rows = dict(LEVEL_ROW.findall(path.read_text(encoding="utf-8")))
        assert sorted(rows) == ["0", "1", "2"], path.name
        for ring, level in needed.items():
            found = [one for one, row in sorted(rows.items()) if names[ring][column] in row]
            assert found == [level], (path.name, ring)

    assert "A level never replaces a gate, a critic or an approval." in words_of(ENGLISH)
    greek = "Το επίπεδο δεν παίρνει ποτέ τη θέση μιας πύλης, ενός κριτή ή μιας έγκρισης."
    assert greek in words_of(GREEK)


def test_the_guides_say_why_a_small_model_may_not_change_the_program() -> None:
    for path, heading, ends in (
        (
            ENGLISH,
            "### Why a small local model may improve skills",
            "has no level at all: no model changes it.",
        ),
        (
            GREEK,
            "### Γιατί ένα μικρό τοπικό μοντέλο μπορεί",
            "δεν έχει καθόλου επίπεδο: κανένα μοντέλο δεν τον αλλάζει.",
        ),
    ):
        text = path.read_text(encoding="utf-8")
        section = " ".join(text.split(heading, 1)[1].split("\n## ", 1)[0].split())
        assert ends in section, path.name


def test_the_brake_and_the_way_back_are_told_whole() -> None:
    """Two ways lead out of the brake: a new measurement, and the word of the owner."""
    row = json.loads(POLICY.read_text(encoding="utf-8"))["in_a_row"]
    one, everybody = IN_WORDS[row["model"]], IN_WORDS[row["all"]]
    english, greek = words_of(ENGLISH), words_of(GREEK)

    assert f"after {one[0]} failed changes in a row, a model goes to level 0" in english
    assert (
        f"after {everybody[0]} failed changes in a row, whoever wrote them, all changes stop"
        in english
    )
    assert "until it has passed a new measurement, or until you release it" in english
    assert "You see first what changes, and the program asks before it does it" in english

    assert (
        f"μετά από {one[1]} αποτυχημένες αλλαγές στη σειρά, ένα μοντέλο πέφτει στο επίπεδο 0"
        in greek
    )
    assert (
        f"μετά από {everybody[1]} αποτυχημένες αλλαγές στη σειρά, όποιος κι αν τις έγραψε" in greek
    )
    assert "ώσπου να περάσει μια νέα μέτρηση, ή ώσπου να το ελευθερώσεις εσύ" in greek
    assert "Βλέπεις πρώτα τι θα αλλάξει, και το πρόγραμμα ρωτά πριν το κάνει" in greek


def test_the_promises_about_a_measurement_are_those_of_the_program() -> None:
    """The words stand in the help of the program too, so a guide cannot promise more than it."""
    english = words_of(ENGLISH)
    promised = {
        ("bench", "hardware"): ["less than a minute", "Ctrl-C stops it", "private folder"],
        ("bench", "model"): ["never another model", "adds to the first and does not replace it"],
    }
    for command, phrases in promised.items():
        told = help_of(*command)
        for phrase in phrases:
            assert phrase in told, f"{' '.join(command)} --help: {phrase}"
            assert phrase in english, f"ABILITY.md: {phrase}"
    greek = words_of(GREEK)
    for phrase in (
        "λιγότερο από ένα λεπτό",
        "ποτέ άλλο μοντέλο",
        "προστίθεται στην πρώτη, δεν την αντικαθιστά",
    ):
        assert phrase in greek
