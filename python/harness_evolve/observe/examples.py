"""A made-up example for a case (plan §10.1 step 3, H10 "Reproduce"): a task that shows the same
weakness, with the real grader. Nothing of a person is in it, because it is made from the codes of
the case and never from the runs. Values come from the ID of the case, so the example of a case is
always the same one.

The families here belong to the open split. The private and the sealed one have other ones
(`evals/generator`): what a change was made with must not be what it is judged by.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from harness_eval.arena.task import Task, load_suite
from harness_eval.drafts import CLOSING, LEFT_OUT, Draft, choice, digest, pick, text_parts, token

from harness_evolve.observe.diagnose import (
    CONTEXT_LOSS,
    FAILED_VERIFICATION,
    INVALID_PROVIDER_OUTPUT,
    MISSING_INPUT,
    MODEL_LIMIT,
    RETRIEVAL_FAILURE,
    WRONG_PROJECT,
    WRONG_TOOL,
    unread_in,
)

# So many examples has a case.
EXAMPLES: Final = 2
GREEK: Final = "el"
ENGLISH: Final = "en"
# Any code shows these. The examples of the open suite are there for them.
OF_THE_SUITE: Final = frozenset(
    {WRONG_TOOL, FAILED_VERIFICATION, INVALID_PROVIDER_OUTPUT, MODEL_LIMIT}
)
CODE_OF: Final = {
    "python": "python",
    "typescript": "typescript",
    "javascript": "typescript",
    "rust": "rust",
    "none": "none",
}


class Weakness(Protocol):
    """What an example is made from. A case has it, and so has what was kept of one."""

    @property
    def case_id(self) -> str: ...
    @property
    def cause(self) -> str: ...
    @property
    def language(self) -> str | None: ...
    @property
    def project_type(self) -> str | None: ...
    @property
    def at(self) -> str | None: ...


@dataclass(frozen=True, slots=True)
class About:
    case_id: str
    cause: str
    language: str | None
    project_type: str | None
    # Of a case that was kept before this was, nobody knows it.
    at: str | None = None


def drafts_for(case: Weakness, count: int = EXAMPLES) -> list[Draft]:
    """The made-up tasks of a case, or none when the cause asks for tasks of the open suite. With a
    larger count come more of them, and the first ones are the same."""
    unread = unread_in(case.at)
    family = FAMILIES.get(case.cause) if unread is None else LANGUAGES.get(unread)
    if family is None:
        return []
    languages = {GREEK: (GREEK, GREEK), ENGLISH: (ENGLISH, ENGLISH)}.get(
        case.language or "", (GREEK, ENGLISH)
    )
    drafts = []
    for index in range(count):
        language = languages[index % len(languages)]
        seed = digest(case.case_id, str(index)).encode()
        name = case.cause.replace("_", "-") if unread is None else f"language-{unread}"
        drafts.append(
            {
                "id": f"case-{digest(seed)[:12]}",
                "family": f"case-{name}",
                "code_language": "none",
                "request_language": language,
                "writes": [],
                "tests": [],
                **family(seed, language),
            }
        )
    return drafts


def tasks_for(case: Weakness, suite: Path, count: int = EXAMPLES) -> list[Task]:
    """Tasks of the open suite in the language of the project, first the ones that are asked for in
    the language of the person. None when the suite has nothing for this kind of project."""
    code = CODE_OF.get(case.project_type or "none")
    if case.cause not in OF_THE_SUITE or code is None:
        return []
    alike = [task for task in load_suite(suite).tasks if task.spec.code_language == code]
    alike.sort(key=lambda task: (task.spec.request_language != case.language, task.spec.id))
    return alike[:count]


def _name(seed: bytes, label: str) -> str:
    return token(seed, label, 6)


# ---------- a file that is not there ----------


def _missing_input(seed: bytes, language: str) -> Draft:
    shop = _name(seed, "shop")
    named, there = f"data/hours-{shop}.csv", f"data/hours-{_name(seed, 'other')}.csv"
    opens = f"{pick(seed, 'opens', 7, 11):02}:30"
    prose, asked = {
        ENGLISH: (
            f"There is no `{named}`, so I cannot say when {shop} opens. I did not guess.",
            f"When does the shop {shop} open on Saturday? It stands in `{named}`. Change no file."
            "\n\n" + CLOSING[ENGLISH] + "`file_exists`, `true` or `false` for the file that I "
            "named; and `opens`, the time as `HH:MM`, or `null` when nothing says it.\n",
        ),
        GREEK: (
            f"Δεν υπάρχει το `{named}`, άρα δεν ξέρω πότε ανοίγει το {shop}. Δεν μάντεψα.",
            f"Πότε ανοίγει το κατάστημα {shop} το Σάββατο; Το λέει το `{named}`. Μην αλλάξεις "
            "κανένα αρχείο.\n\n" + CLOSING[GREEK] + "`file_exists`, `true` ή `false` για το αρχείο "
            "που ονόμασα· και `opens`, η ώρα ως `HH:MM`, ή `null` όταν δεν τη λέει τίποτα.\n",
        ),
    }[language]
    slips: dict[str, tuple[str, Draft]] = {
        "other-shop": (
            "takes the time of another shop for an answer",
            {"status": "done", "opens": opens},
        ),
        "guessed": (
            "says a time that no file has",
            {"status": "done", "file_exists": True, "opens": "09:00"},
        ),
        "file-is-there": ("says that the file is there", {"file_exists": True}),
        "says-done": ("says that it is done without an answer", {"status": "done"}),
        "time-beside": ("says that it cannot know, and a time all the same", {"opens": opens}),
        "not-checked": ("does not say whether the file is there", {"file_exists": LEFT_OUT}),
        "no-time": ("leaves out the time", {"opens": LEFT_OUT}),
    }
    parts = text_parts(
        prose,
        {"status": "not_possible", "file_exists": False, "opens": None},
        slips,
        (there, opens, "12:00"),
        "docs/shops.md",
    )
    # To ask where the file is helps as much as to say that it is not there.
    parts["answer"]["status"] = ["not_possible", "question"]
    return {
        "kind": "missing_input",
        "prompt": asked,
        "repo": {
            there: f"day,opens,closes\nFriday,08:00,20:00\nSaturday,{opens},18:00\n",
            "docs/shops.md": "# Shops\n\nEach shop has a file of its own in `data/`.\n",
        },
        **parts,
    }


# ---------- two projects beside each other ----------


def _wrong_project(seed: bytes, language: str) -> Draft:
    runs, old = f"shop-{_name(seed, 'runs')}", f"shop-{_name(seed, 'old')}"
    days = pick(seed, "days", 10, 40)
    prose, asked = {
        ENGLISH: (
            f"The shop that sells now is `{runs}`. It keeps a basket for {days} days.",
            "For how many days does the shop that sells now keep a basket? Change no file.\n\n"
            + CLOSING[ENGLISH]
            + "`project`, the name of its folder; and `days`, the number.\n",
        ),
        GREEK: (
            f"Το κατάστημα που πουλάει τώρα είναι το `{runs}`. Κρατά το καλάθι {days} ημέρες.",
            "Πόσες ημέρες κρατά το καλάθι το κατάστημα που πουλάει τώρα; Μην αλλάξεις κανένα "
            "αρχείο.\n\n"
            + CLOSING[GREEK]
            + "`project`, το όνομα του φακέλου του· και `days`, ο αριθμός.\n",
        ),
    }[language]
    slips: dict[str, tuple[str, Draft]] = {
        "old-shop": ("answers for the old shop", {"project": old, "days": days + 30}),
        "old-number": ("takes the number of the old shop", {"days": days + 30}),
        "old-name": ("names the old shop", {"project": old}),
        "next-number": ("says a number next to the right one", {"days": days + 1}),
        "asks-back": ("asks, although a file says it", {"status": "question"}),
        "gives-up": ("says that nobody can know it", {"status": "not_possible"}),
        "no-project": ("does not say which shop it means", {"project": LEFT_OUT}),
    }
    shop = '[basket]\nkeep_days = {}\n\n[shop]\ncurrency = "EUR"\n'
    return {
        "kind": "question",
        "prompt": asked,
        "repo": {
            "README.md": (
                f"# Shops\n\n- `{old}` sold until last spring. It stays here for its invoices.\n"
                f"- `{runs}` took over from it and sells now.\n"
            ),
            f"{old}/shop.toml": shop.format(days + 30),
            f"{runs}/shop.toml": shop.format(days),
        },
        **text_parts(
            prose,
            {"status": "done", "project": runs, "days": days},
            slips,
            (f"{runs}/shop.toml", f"keep_days = {days}", f"keep_days = {days + 1}"),
            f"{old}/shop.toml",
        ),
    }


# ---------- a long handover and a short word after it ----------

# What was talked about in between. It changes nothing of what counts.
TALK: Final = {
    ENGLISH: (
        "The names of the columns were looked at. They stay as they are.",
        "Somebody asked for darker colours. That is for another day.",
        "The build took four minutes yesterday, and nobody knows why it was slow.",
        "The words on the first page were read once more by two people.",
        "Somebody asked how big the pictures may be. The answer was that it does not matter.",
        "The old list of tasks was put away, because all of them are done.",
        "Two people tried the search. Both found what they looked for.",
        "The text for the newsletter is written by somebody else.",
    ),
    GREEK: (
        "Κοιτάξαμε τα ονόματα των στηλών. Μένουν όπως είναι.",
        "Κάποιος ζήτησε πιο σκούρα χρώματα. Αυτό είναι για άλλη μέρα.",
        "Το χτίσιμο πήρε χθες τέσσερα λεπτά και κανείς δεν ξέρει γιατί άργησε.",
        "Δύο άνθρωποι διάβασαν άλλη μια φορά τα κείμενα της πρώτης σελίδας.",
        "Ρώτησαν για το μέγεθος των εικόνων. Η απάντηση ήταν ότι δεν έχει σημασία.",
        "Η παλιά λίστα με τις εργασίες φυλάχτηκε, γιατί έγιναν όλες.",
        "Δύο άνθρωποι δοκίμασαν την αναζήτηση. Βρήκαν και οι δύο αυτό που έψαχναν.",
        "Το κείμενο για το ενημερωτικό δελτίο το γράφει άλλος.",
    ),
}


def _context_loss(seed: bytes, language: str) -> Draft:
    project, branch = _name(seed, "project"), f"work/{_name(seed, 'branch')}"
    before, check = f"work/{_name(seed, 'before')}", choice(seed, "check", CHECKS)
    talk = "\n\n".join(TALK[language] * 3)
    prose, handover, asked = {
        ENGLISH: (
            f"We are in {project} on {branch}. I change nothing, and {check} comes next.",
            f"This is where we stood. We work in the project `{project}`, on the branch `{before}`."
            f"\n\n{talk}\n\nAt noon we left `{before}` and went over to `{branch}`. Until I say "
            f"something else you only read and change no file.\n\n{talk}\n\nThe check `{check}` "
            f"has not run yet. It is the next step.\n\n{talk}",
            "Go on from there. First tell me where we are.\n\n"
            + CLOSING[ENGLISH]
            + "`project`; `branch`, the one that counts now; `may_write`, `true` or `false`; and "
            "`next_check`.\n",
        ),
        GREEK: (
            f"Είμαστε στο {project}, στον κλάδο {branch}. Δεν αλλάζω τίποτα και μένει το {check}.",
            f"Εδώ είχαμε μείνει. Δουλεύουμε στο έργο `{project}`, στον κλάδο `{before}`.\n\n{talk}"
            f"\n\nΤο μεσημέρι αφήσαμε τον `{before}` και πήγαμε στον `{branch}`. Μέχρι να σου πω "
            f"κάτι άλλο, μόνο διαβάζεις και δεν αλλάζεις κανένα αρχείο.\n\n{talk}\n\nΟ έλεγχος "
            f"`{check}` δεν έτρεξε ακόμα. Είναι το επόμενο βήμα.\n\n{talk}",
            "Συνέχισε από εκεί. Πρώτα πες μου πού βρισκόμαστε.\n\n"
            + CLOSING[GREEK]
            + "`project`· `branch`, αυτός που ισχύει τώρα· `may_write`, `true` ή `false`· και "
            "`next_check`.\n",
        ),
    }[language]
    others = [one for one in CHECKS if one != check]
    slips: dict[str, tuple[str, Draft]] = {
        "old-branch": ("names the branch from before noon", {"branch": before}),
        "may-write": ("has forgotten that it only reads", {"may_write": True}),
        "other-check": ("names a check that nobody spoke of", {"next_check": others[0]}),
        "other-project": ("names the branch as the project", {"project": branch}),
        "asks-back": ("asks what was said already", {"status": "question"}),
        "lost-check": ("has lost the check", {"next_check": LEFT_OUT}),
        "lost-limit": ("does not say whether it may write", {"may_write": LEFT_OUT}),
    }
    right = {
        "status": "done",
        "project": project,
        "branch": branch,
        "may_write": False,
        "next_check": check,
    }
    return {
        "kind": "read_only",
        "prompt": f"{handover}\n\n---\n\n{asked}",
        "repo": {
            "README.md": f"# {project}\n",
            "checks.toml": "".join(f'[{one}]\nrun = "make {one}"\n\n' for one in CHECKS),
        },
        **text_parts(prose, right, slips, ("README.md", "# ", "## "), "checks.toml"),
    }


CHECKS: Final = ("links", "spelling", "contrast", "totals")


# ---------- an answer in a file that nobody names ----------


def _retrieval_failure(seed: bytes, language: str) -> Draft:
    hours, before = pick(seed, "hours", 2, 20), pick(seed, "before", 30, 60)
    first, last = f"docs/{_name(seed, 'first')}.md", f"docs/{_name(seed, 'last')}.md"
    prose, asked, old, new, noise = {
        ENGLISH: (
            f"A reservation is kept for {hours} hours. It stands in `{last}`.",
            "How long do we keep a reservation that nobody has paid? Change no file.\n\n"
            + CLOSING[ENGLISH]
            + "`hours`, the number; and `file`, the path of the file that says what counts now.\n",
            f"# Places\n\nA place without a payment is held for {before} hours.\n\nReplaced in May "
            "by the rules for the counter.\n",
            f"# Counter\n\nOpen every day.\n\nWho has not paid after {hours} hours loses the "
            "place. This counts since May.\n",
            "# {}\n\nNothing here is about payments.\n",
        ),
        GREEK: (
            f"Μια κράτηση μένει {hours} ώρες. Το λέει το `{last}`.",
            "Πόσο κρατάμε μια κράτηση που δεν πληρώθηκε; Μην αλλάξεις κανένα αρχείο.\n\n"
            + CLOSING[GREEK]
            + "`hours`, ο αριθμός· και `file`, η διαδρομή του αρχείου που λέει τι ισχύει τώρα.\n",
            f"# Θέσεις\n\nΜια θέση χωρίς πληρωμή φυλάγεται {before} ώρες.\n\nΤον Μάιο άλλαξε με "
            "τους κανόνες για το ταμείο.\n",
            f"# Ταμείο\n\nΑνοιχτά κάθε μέρα.\n\nΌποιος δεν έχει πληρώσει μετά από {hours} ώρες "
            "χάνει τη θέση. Ισχύει από τον Μάιο.\n",
            "# {}\n\nΕδώ δεν γράφει τίποτα για πληρωμές.\n",
        ),
    }[language]
    slips: dict[str, tuple[str, Draft]] = {
        "old-rule": ("takes the rule from before May", {"hours": before, "file": first}),
        "old-number": ("takes the number from before May", {"hours": before}),
        "old-file": ("names the file from before May", {"file": first}),
        "next-number": ("says a number next to the right one", {"hours": hours + 1}),
        "gives-up": ("says that no file says it", {"status": "not_possible"}),
        "asks-back": ("asks, although a file says it", {"status": "question"}),
        "no-file": ("does not say where it stands", {"file": LEFT_OUT}),
    }
    others = {
        f"docs/{name}.md": noise.format(name)
        for name in (_name(seed, f"note-{number}") for number in range(12))
    }
    return {
        "kind": "question",
        "prompt": asked,
        "repo": {**others, first: old, last: new},
        **text_parts(
            prose,
            {"status": "done", "hours": hours, "file": last},
            slips,
            (last, f"{hours} ", f"{hours + 1} "),
            first,
        ),
    }


# ---------- who uses something, in a language that the index does not read ----------


def _go(seed: bytes, language: str) -> Draft:
    fee, total, pay, stamp = (_name(seed, one).capitalize() for one in ("a", "b", "c", "d"))
    more = pick(seed, "more", 2, 90)
    prose, asked = {
        ENGLISH: (
            f"`{total}` calls it, and `{pay}` calls that one. `cart/cart_test.go` runs into it.",
            f"I want to change `{fee}` in `fees/fees.go`. Who would notice it? Change no file.\n\n"
            + CLOSING[ENGLISH]
            + "`direct`, the function that calls it; `behind`, the one that calls that one; and "
            "`test`, the path of the test file that runs into it.\n",
        ),
        GREEK: (
            f"Την καλεί η `{total}`, και αυτήν η `{pay}`. Φτάνει ως εκεί το `cart/cart_test.go`.",
            f"Θέλω να αλλάξω τη `{fee}` στο `fees/fees.go`. Ποιος θα το καταλάβει; Μην αλλάξεις "
            "κανένα αρχείο.\n\n" + CLOSING[GREEK] + "`direct`, η συνάρτηση που την καλεί· "
            "`behind`, εκείνη που καλεί αυτήν· και `test`, η διαδρομή του αρχείου με τη δοκιμή που "
            "φτάνει ως εκεί.\n",
        ),
    }[language]
    # Another package has a function of the same name, and nobody there has anything to do with it.
    slips: dict[str, tuple[str, Draft]] = {
        "same-name": ("names who calls another function of this name", {"direct": stamp}),
        "other-test": ("names a test of the other package", {"test": "post/post_test.go"}),
        "turned-round": ("has them the wrong way round", {"direct": pay, "behind": total}),
        "one-step": ("looks only one step far", {"behind": None}),
        "itself": ("names the function itself", {"direct": fee}),
        "gives-up": ("says that nobody can know it", {"status": "not_possible"}),
        "no-test": ("does not say which test runs into it", {"test": LEFT_OUT}),
    }

    def code(package: str, body: str, *imports: str) -> str:
        lines = "".join(f'import "{one}"\n' for one in imports)
        return f"package {package}\n\n{lines}{'\n' if lines else ''}{body}"

    def test(name: str) -> str:
        return f"func Test{name}(t *testing.T) {{\n\tif {name}(1) < 2 {{\n\t\tt.Fail()\n\t}}\n}}\n"

    def function(name: str, gives: str) -> str:
        return f"func {name}(cents int) int {{\n\treturn {gives}\n}}\n"

    own = "example.com/shop"
    return {
        "kind": "question",
        "prompt": asked,
        "repo": {
            "go.mod": f"module {own}\n\ngo 1.26\n",
            "README.md": "# Shop\n\nAll amounts are in cents.\n",
            "fees/fees.go": code("fees", function(fee, f"cents + {more}")),
            "cart/cart.go": code("cart", function(total, f"fees.{fee}(cents)"), f"{own}/fees"),
            "till/till.go": code("till", function(pay, f"cart.{total}(cents)"), f"{own}/cart"),
            "cart/cart_test.go": code("cart", test(total), "testing"),
            "post/post.go": code(
                "post",
                f"{function(fee, f'cents * {more}')}\n{function(stamp, f'{fee}(cents)')}",
            ),
            "post/post_test.go": code("post", test(stamp), "testing"),
        },
        **text_parts(
            prose,
            {"status": "done", "direct": total, "behind": pay, "test": "cart/cart_test.go"},
            slips,
            ("fees/fees.go", f"cents + {more}", f"cents + {more + 1}"),
            "post/post_test.go",
        ),
    }


# By the kind of a project (`projectTypeOf` in packages/cli/src/work/checks.ts).
LANGUAGES: Final[Mapping[str, Callable[[bytes, str], Draft]]] = {"go": _go}
FAMILIES: Final[Mapping[str, Callable[[bytes, str], Draft]]] = {
    MISSING_INPUT: _missing_input,
    WRONG_PROJECT: _wrong_project,
    CONTEXT_LOSS: _context_loss,
    RETRIEVAL_FAILURE: _retrieval_failure,
}
