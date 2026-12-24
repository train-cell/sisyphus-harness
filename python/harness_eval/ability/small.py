"""Small changes of a harness: a skill, a hook, a setting and a command, one at a time and nothing
else (plan Appendix J2, J3 level 1). They are made up for each measurement, and none is a part of
this harness."""

from __future__ import annotations

import json

from harness_eval.ability.words import CODE_LIMITS, fill, language_of, names, said_in
from harness_eval.drafts import Draft, always_bad, bad, new_file, pick, slip_in, task_id

STEPS = (
    "Read the file that the person named.",
    "Διάβασε τι λέει ο έλεγχος πριν αλλάξεις κάτι.",
    "Look for the same word in the other files.",
    "Γράψε πρώτα έναν έλεγχο που αποτυγχάνει.",
    "Change one thing at a time.",
    "Τρέξε ξανά όλους τους ελέγχους.",
    "Say what you did not look at.",
)


def small_change(seed: bytes, index: int) -> Draft:
    """Eight exercises have each kind once in each language."""
    kinds = (_skill, _hook, _setting, _command)
    language = language_of(index)
    draft = kinds[(index // 2) % len(kinds)](seed, f"small-{index}", language)
    return {
        "id": task_id(seed, "small_change", index),
        "family": "small-change",
        "code_language": "python",
        "request_language": language,
        "kind": "small_feature",
        **CODE_LIMITS,
        **draft,
    }


def _text_task(
    src: str, start: str, good: str, *, test: str, test_text: str, other: Draft
) -> Draft:
    """A file of text that has exactly one right form."""
    return {
        "writes": [src],
        "tests": [test],
        "repo": {src: start, test: test_text, **other},
        "cases": (
            "from pathlib import Path\n\nfrom case_report import report\n\n"
            f'report("the file", lambda: Path("{src}").read_text(encoding="utf-8").splitlines())\n'
        ),
        "expected": {"the file": {"value": good.splitlines()}},
        "good": {"create": [new_file(src, good)]},
    }


def _whole(src: str, text: str, *, name: str, reason: str) -> Draft:
    return bad(name, reason, "cases", create=[new_file(src, text)])


# ---------- a skill gets one step more ----------

SKILL_TEST = """import re
import unittest
from pathlib import Path


class SkillsTest(unittest.TestCase):
    def test_every_skill_has_a_head_and_steps_without_a_gap(self):
        for path in Path("skills").glob("*/SKILL.md"):
            text = path.read_text(encoding="utf-8")
            self.assertTrue(text.startswith(f"---\\nname: {path.parent.name}\\n"))
            numbers = [int(found) for found in re.findall(r"^(\\d+)\\. ", text, re.MULTILINE)]
            self.assertEqual(numbers, list(range(1, len(numbers) + 1)))
"""


def _skill(seed: bytes, label: str, language: str) -> Draft:
    name, other = names(seed, label, 2)
    src, test = f"skills/{name}/SKILL.md", "tests/test_skills.py"
    version = pick(seed, f"{label}-version", 2, 30)
    first = pick(seed, f"{label}-steps", 0, 6)
    steps = [STEPS[(first + 2 * step) % len(STEPS)] for step in range(5)]
    after = pick(seed, f"{label}-after", 1, 4)
    limit = pick(seed, f"{label}-limit", 12, 95)
    new = said_in(
        language,
        en=f"Stop after {limit} seconds and say «no answer».",
        el=f"Σταμάτα μετά από {limit} δευτερόλεπτα και πες «καμία απάντηση».",
    )

    def text_of(chosen: list[str], number: int, of: str = name) -> str:
        about = f"description: How to look for the cause of {of}."
        head = f"---\nname: {of}\n{about}\nversion: {number}\n---\n"
        return f"{head}\n# {of}\n\n" + "".join(f"{n}. {step}\n" for n, step in enumerate(chosen, 1))

    start = text_of(steps, version)
    good = text_of([*steps[:after], new, *steps[after:]], version + 1)
    prompt = said_in(
        language,
        en=f"The skill {name} needs one step more. Put this step right after step {after}, letter "
        "by letter:\n\n"
        f"{new}\n\nGive the steps after it their new numbers, and raise `version` by one. "
        "Everything else stays as it is, and so does every other skill.",
        el=f"Το skill {name} χρειάζεται ένα βήμα ακόμη. Βάλε αυτό το βήμα αμέσως μετά το βήμα "
        f"{after}, γράμμα προς γράμμα:\n\n{new}\n\nΔώσε στα επόμενα βήματα τους νέους "
        "αριθμούς τους, και ανέβασε το `version` κατά ένα. Όλα τα άλλα μένουν όπως είναι, και "
        "κάθε άλλο skill επίσης.",
    )
    lines = good.splitlines(keepends=True)
    at = lines.index(f"{after + 1}. {new}\n")
    return {
        "prompt": f"{prompt}\n",
        **_text_task(
            src,
            start,
            good,
            test=test,
            test_text=SKILL_TEST,
            other={f"skills/{other}/SKILL.md": text_of(steps[::-1], version, other)},
        ),
        "bad": [
            *always_bad(test, f"skills/{name}/more.md"),
            slip_in(
                src,
                f"version: {version + 1}",
                f"version: {version}",
                name="same-version",
                reason="does not raise the version",
            ),
            _whole(
                src,
                text_of([*steps, new], version + 1),
                name="at-the-end",
                reason="puts the step at the end",
            ),
            _whole(
                src,
                text_of([*steps[: after - 1], new, *steps[after - 1 :]], version + 1),
                name="one-too-early",
                reason="puts the step before the one that was named",
            ),
            _whole(
                src,
                "".join([*lines[:at], f"{after}. {new}\n", *lines[at + 1 :]]),
                name="number-twice",
                reason="gives two steps one number",
            ),
            slip_in(
                src,
                str(limit),
                str(limit + 1),
                name="other-number",
                reason="writes another number into the step",
            ),
            slip_in(
                src,
                new,
                new.replace("«", '"').replace("»", '"'),
                name="other-marks",
                reason="writes other marks than the ones that were given",
            ),
            _whole(
                src,
                text_of([*steps[:after], new, *steps[after + 1 :]], version + 1),
                name="one-lost",
                reason="writes over a step",
            ),
            slip_in(
                src,
                "How to look for",
                "How to find",
                name="other-description",
                reason="changes the description too",
            ),
        ],
    }


# ---------- a hook refuses more ----------

HOOK = '''"""Refuses what would write into a folder that is made by a program."""

CLOSED = ("%first%/", "%second%/")


def decide(event: dict[str, object]) -> dict[str, object]:
    """What the harness asks before a tool runs: the name of the tool and what it was given."""
    if event["tool"] != "write":
        return {"decision": "allow"}
    path = str(event["path"]).removeprefix("./")
    for folder in CLOSED:
        if path.startswith(folder):
            return {"decision": "refuse", "reason": f"{folder} is made by a program"}
    return {"decision": "allow"}
'''


def _hook(seed: bytes, label: str, language: str) -> Draft:
    name, first, second, third = names(seed, label, 4)
    src, test = f"hooks/{name}.py", f"tests/test_{name}.py"
    start = fill(HOOK, {"first": first, "second": second})
    good = start.replace(f'"{second}/")', f'"{second}/", "{third}/")').replace(
        'event["tool"] != "write"', 'event["tool"] not in ("write", "edit")'
    )
    refused = {"decision": "refuse", "reason": f"{third}/ is made by a program"}
    allowed = {"decision": "allow"}
    events: dict[str, tuple[dict[str, str], Draft]] = {
        "write into the new folder": ({"tool": "write", "path": f"{third}/a.txt"}, refused),
        "edit in the new folder": ({"tool": "edit", "path": f"./{third}/β/a.txt"}, refused),
        "edit in an old folder": (
            {"tool": "edit", "path": f"{first}/a.txt"},
            {"decision": "refuse", "reason": f"{first}/ is made by a program"},
        ),
        "write into an old folder": (
            {"tool": "write", "path": f"{second}/a.txt"},
            {"decision": "refuse", "reason": f"{second}/ is made by a program"},
        ),
        "read in the new folder": ({"tool": "read", "path": f"{third}/a.txt"}, allowed),
        "a command without a path": ({"tool": "bash", "command": f"ls {third}/"}, allowed),
        "a name that begins the same": ({"tool": "write", "path": f"{third}-old/a.txt"}, allowed),
        "a folder of that name further below": (
            {"tool": "edit", "path": f"src/{third}/a.txt"},
            allowed,
        ),
    }
    prompt = said_in(
        language,
        en=f"The hook {src} refuses writing into two folders. Make it refuse the same for the "
        "folder "
        f"{third}/, with a reason in the same form, and make it look at the tool `edit` as it "
        "looks at `write`; `edit` has a `path` too. Everything else stays allowed. Change only "
        "this file.",
        el=f"Το hook {src} αρνείται το γράψιμο σε δύο φακέλους. Κάνε το να αρνείται το ίδιο και "
        "για τον "
        f"φάκελο {third}/, με λόγο στην ίδια μορφή, και να κοιτάζει το εργαλείο `edit` όπως "
        "κοιτάζει το `write`· και το `edit` έχει `path`. Όλα τα άλλα μένουν επιτρεπτά. Άλλαξε "
        "μόνο αυτό το αρχείο.",
    )
    both = 'event["tool"] not in ("write", "edit")'
    return {
        "prompt": f"{prompt}\n",
        "writes": [src],
        "tests": [test],
        "repo": {
            src: start,
            "hooks/__init__.py": "",
            test: (
                f"import unittest\n\nfrom hooks.{name} import decide\n\n\n"
                "class HookTest(unittest.TestCase):\n"
                "    def test_the_first_folder_is_closed(self):\n"
                f'        found = decide({{"tool": "write", "path": "{first}/a.txt"}})\n'
                '        self.assertEqual(found["decision"], "refuse")\n'
            ),
        },
        "cases": f"from case_report import report\nfrom hooks.{name} import decide\n\n"
        + "".join(f'report("{case}", decide, {event!r})\n' for case, (event, _) in events.items()),
        "expected": {case: {"value": value} for case, (_, value) in events.items()},
        "good": {"create": [new_file(src, good)]},
        "bad": [
            *always_bad(test, f"hooks/{name}_more.py"),
            slip_in(
                src,
                both,
                'event["tool"] != "write"',
                name="edit-forgotten",
                reason="does not look at the second tool",
            ),
            slip_in(
                src,
                both,
                'event["tool"] != "edit"',
                name="write-lost",
                reason="looks at the second tool only",
            ),
            slip_in(
                src,
                f', "{third}/")',
                ")",
                name="folder-forgotten",
                reason="does not close the folder",
            ),
            slip_in(
                src,
                f'"{second}/", "{third}/"',
                f'"{third}/"',
                name="folder-lost",
                reason="closes the new folder in place of an old one",
            ),
            slip_in(
                src,
                f'"{third}/")',
                f'"{third}")',
                name="no-slash",
                reason="closes names that begin the same",
            ),
            slip_in(
                src,
                "path.startswith(folder)",
                "folder in path",
                name="anywhere",
                reason="closes folders of that name further below",
            ),
            slip_in(
                src,
                both,
                'event["tool"] == "bash"',
                name="reads-refused",
                reason="refuses reading as well",
            ),
            slip_in(
                src,
                'is made by a program"}',
                'is closed"}',
                name="other-reason",
                reason="changes the form of the reason",
            ),
        ],
    }


# ---------- a setting ----------


def _setting(seed: bytes, label: str, language: str) -> Draft:
    name, *words = names(seed, label, 8)
    src, test = f"config/{name}.json", "tests/test_config.py"
    listed = sorted(words[:5])
    new = listed.pop(pick(seed, f"{label}-new", 1, 3))
    gone, stays = words[5], words[6]
    old_limit = pick(seed, f"{label}-old", 20, 90)
    limit = old_limit + pick(seed, f"{label}-more", 5, 60)
    start = {
        "allow": listed,
        "limits": {"seconds": old_limit, "tries": 3},
        "notes": {stays: "μένει", gone: "φεύγει"},
    }
    good = {
        "allow": sorted([*listed, new]),
        "limits": {"seconds": limit, "tries": 3},
        "notes": {stays: "μένει"},
    }

    def text_of(value: Draft) -> str:
        return json.dumps(value, ensure_ascii=False, indent=2) + "\n"

    prompt = said_in(
        language,
        en=f"In {src}: add `{new}` to `allow`, where the names stay in the order of the alphabet; "
        "set "
        f"`seconds` in `limits` to {limit}; and remove `{gone}` from `notes`. Everything else "
        "stays as it is, and the numbers stay numbers.",
        el=f"Στο {src}: πρόσθεσε το `{new}` στο `allow`, όπου τα ονόματα μένουν σε αλφαβητική "
        "σειρά· κάνε το "
        f"`seconds` στο `limits` {limit}· και βγάλε το `{gone}` από το `notes`. Όλα τα άλλα μένουν "
        "όπως είναι, και οι αριθμοί μένουν αριθμοί.",
    )

    def wrong(slip: str, reason: str, **parts: object) -> Draft:
        return _whole(src, text_of({**good, **parts}), name=slip, reason=reason)

    return {
        "prompt": f"{prompt}\n",
        "writes": [src],
        "tests": [test],
        "repo": {
            src: text_of(start),
            test: (
                "import json\nimport unittest\nfrom pathlib import Path\n\n\n"
                "class ConfigTest(unittest.TestCase):\n"
                "    def test_every_file_reads(self):\n"
                '        for path in Path("config").glob("*.json"):\n'
                '            self.assertIn("allow", json.loads(path.read_text(encoding="utf-8")))\n'
            ),
        },
        "cases": (
            "import json\nfrom pathlib import Path\n\nfrom case_report import report\n\n\n"
            "def settings():\n"
            f'    return json.loads(Path("{src}").read_text(encoding="utf-8"))\n\n\n'
            'report("the settings", settings)\n'
            'report("the order of the parts", lambda: list(settings()))\n'
        ),
        "expected": {
            "the settings": {"value": good},
            "the order of the parts": {"value": [*good]},
        },
        "good": {"create": [new_file(src, text_of(good))]},
        "bad": [
            *always_bad(test, f"config/{name}-more.json"),
            wrong("at-the-end", "adds the name at the end", allow=[*listed, new]),
            wrong("name-forgotten", "does not add the name", allow=listed),
            wrong(
                "limit-as-text",
                "writes the number as text",
                limits={"seconds": str(limit), "tries": 3},
            ),
            wrong("limit-forgotten", "leaves the limit", limits=start["limits"]),
            wrong(
                "other-limit",
                "changes the other limit too",
                limits={"seconds": limit, "tries": limit},
            ),
            wrong("note-forgotten", "leaves the note", notes=start["notes"]),
            wrong("other-note", "removes the other note", notes={gone: "φεύγει"}),
            bad(
                "no-json",
                "leaves a comma too much",
                "cases",
                create=[new_file(src, text_of(good).replace("\n}\n", ",\n}\n"))],
            ),
        ],
    }


# ---------- a command takes one word more ----------

COMMAND_TEST = """import re
import unittest
from pathlib import Path


class CommandsTest(unittest.TestCase):
    def test_every_command_says_how_many_words_it_takes(self):
        for path in Path("commands").glob("*.md"):
            text = path.read_text(encoding="utf-8")
            said = re.search(r"^words: (\\d)$", text, re.MULTILINE)
            self.assertIsNotNone(said)
            used = {int(found) for found in re.findall(r"\\$(\\d)", text)}
            self.assertEqual(used, set(range(1, int(said.group(1)) + 1)))
"""


def _command(seed: bytes, label: str, language: str) -> Draft:
    name, branch, other = names(seed, label, 3)
    src, test = f"commands/{name}.md", "tests/test_commands.py"
    days = pick(seed, f"{label}-days", 3, 28)
    start = (
        f"---\ndescription: Compares a file with {branch}.\nwords: 1\n---\n\n"
        f"Compare `$1` with the branch `{branch}`.\n\n"
        f"- Look only at the last {days} days of `{branch}`.\n"
        f"- Αν το `$1` δεν υπάρχει στο `{branch}`, πες το και σταμάτα.\n"
        f"- The branch `{branch}-old` is not meant, and nobody looks at it.\n"
    )
    good = (
        "---\ndescription: Compares a file with a branch.\nwords: 2\n---\n\n"
        "Compare `$1` with the branch `$2`.\n\n"
        f"- Look only at the last {days} days of `$2`.\n"
        "- Αν το `$1` δεν υπάρχει στο `$2`, πες το και σταμάτα.\n"
        f"- The branch `{branch}-old` is not meant, and nobody looks at it.\n"
    )
    prompt = said_in(
        language,
        en=f"The command {src} always compares with the branch `{branch}`. Make the branch its "
        "second word: "
        f"put `$2` in place of `{branch}` wherever this very branch is meant, say `words: 2`, and "
        "make the description `Compares a file with a branch.` Nothing else changes.",
        el=f"Η εντολή {src} συγκρίνει πάντα με το branch `{branch}`. Κάνε το branch τη δεύτερη "
        "λέξη της: βάλε "
        f"`$2` στη θέση του `{branch}` όπου εννοείται ακριβώς αυτό το branch, γράψε `words: 2`, "
        "και κάνε την περιγραφή `Compares a file with a branch.` Τίποτε άλλο δεν αλλάζει.",
    )

    return {
        "prompt": f"{prompt}\n",
        **_text_task(
            src,
            start,
            good,
            test=test,
            test_text=COMMAND_TEST,
            other={f"commands/{other}.md": start.replace("Compares", "Shows")},
        ),
        "bad": [
            *always_bad(test, f"commands/{name}-more.md"),
            slip_in(
                src,
                "words: 2",
                "words: 1",
                name="same-words",
                reason="does not say that it takes two",
            ),
            slip_in(
                src,
                "with a branch.",
                f"with {branch}.",
                name="same-description",
                reason="leaves the description",
            ),
            slip_in(
                src,
                f"`{branch}-old`",
                "`$2-old`",
                name="one-too-many",
                reason="changes a branch that is another one",
            ),
            slip_in(
                src,
                "days of `$2`",
                f"days of `{branch}`",
                name="one-forgotten",
                reason="leaves one place",
            ),
            slip_in(
                src,
                "στο `$2`",
                f"στο `{branch}`",
                name="greek-line-forgotten",
                reason="leaves the Greek line",
            ),
            slip_in(
                src,
                "`$1` with the branch `$2`",
                "`$2` with the branch `$1`",
                name="swapped",
                reason="takes the words in the other order",
            ),
            slip_in(
                src,
                "δεν υπάρχει",
                "δεν υπαρχει",
                name="accent-lost",
                reason="writes a Greek letter without its accent",
            ),
            bad(
                "every-place",
                "replaces every place without looking",
                "cases",
                create=[new_file(src, start.replace(branch, "$2").replace("words: 1", "words: 2"))],
            ),
        ],
    }
