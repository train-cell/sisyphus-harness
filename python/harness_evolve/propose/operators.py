"""Where a change comes from (plan §10.1 step 4, H10 "Experiment"): small fixed rules, and no model.

Each rule knows one kind of part and gives its changes in a fixed order. The least powerful part
that can help is tried first: a setting, then when a skill is used, then a line in the prompt, which
costs its tokens in every request. The texts stand here. Nothing of a person, of a tool or of a
model gets into them, so an instruction in a name stays a name.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from harness_protocol.canonical import canonical_json

from harness_evolve.observe.cases import Case
from harness_evolve.observe.diagnose import (
    CONTEXT_LOSS,
    FAILED_VERIFICATION,
    INVALID_PROVIDER_OUTPUT,
    MODEL_LIMIT,
    RETRIEVAL_FAILURE,
    WRONG_PROJECT,
    WRONG_TOOL,
)
from harness_evolve.propose.part import FILE_OF, POLICY, RULE, SKILL, Part, digest_of, of_model

GREEK: Final = "el"

type Say = tuple[str, str]
"""The same thing in English and in Greek."""


def say(text: Say, language: str | None) -> str:
    return text[1] if language == GREEK else text[0]


@dataclass(frozen=True, slots=True)
class Draft:
    """The part as it would be. Only text yet: nothing is written."""

    part: Part
    files: Mapping[str, bytes]
    # What the change is, for a person.
    what: str
    # About so many tokens more in the prompt of every session.
    tokens_each: int = 0

    @property
    def sha256(self) -> str:
        return digest_of(self.files, self.part.executable)

    def is_only_about(self, setting: str) -> bool:
        """Whether only this one of the settings changes."""
        old, new = (json.loads(files[FILE_OF[POLICY]]) for files in (self.part.files, self.files))
        return [name for name in new if old.get(name) != new[name]] == [setting]


def with_text(part: Part, text: str, what: str, tokens_each: int = 0) -> Draft:
    """The part with another main file. All other files stay as they are."""
    files = {**part.files, FILE_OF[part.kind]: text.encode()}
    return Draft(part, files, what, tokens_each)


def parts_for(case: Case) -> list[tuple[str, str]]:
    """The parts that can help, as ID and kind, the least powerful one first. A setting and a line
    of the prompt belong to one model: what helps a small one only costs a large one."""
    model = of_model(case.model_id)
    found: list[tuple[str, str]] = []
    if case.cause in SETTINGS:
        found.append((f"context.for-{model}", POLICY))
    if case.cause in SKILLS:
        found.append((f"skill.{SKILLS[case.cause][0]}", SKILL))
    if case.cause in LINES:
        found.append((f"rule.for-{model}", RULE))
    return found


def drafts_for(case: Case, part: Part) -> Iterator[Draft]:
    """The changes of this part that the rules know for the cause, in their order."""
    yield from _OF_A_KIND[part.kind](case, part)


# ---------- a setting: when a conversation is shortened, and what stays then ----------

ALLOWANCE: Final = "procedural_allowance_tokens"
_TRIGGER: Final = "trigger_ratio"
SETTINGS: Final = {
    # More room for the rules first. Then a later shortening, so that there are fewer of them.
    CONTEXT_LOSS: (ALLOWANCE, _TRIGGER),
    # What was cut away is looked for in vain.
    RETRIEVAL_FAILURE: (_TRIGGER,),
}
# The starting values of the plan (§7.3).
ALLOWANCES: Final = (300, 500, 600, 700)
# A shortening needs some room itself, so it never waits until the window is full.
TRIGGERS: Final = (0.6, 0.7, 0.8, 0.9)
_SETTING: Final[Mapping[str, Say]] = {
    ALLOWANCE: (
        "Leave room for {new} instead of {old} tokens of learned rules and how-to lines.",
        "Άφησε χώρο για {new} αντί για {old} tokens από κανόνες που έχουν μαθευτεί και οδηγίες.",
    ),
    _TRIGGER: (
        "Shorten a conversation when {new:.0%} of the window is full instead of {old:.0%}.",
        "Συντόμευε μια συζήτηση όταν γεμίσει το {new:.0%} του παραθύρου αντί για το {old:.0%}.",
    ),
}


def _settings(case: Case, part: Part) -> Iterator[Draft]:
    now = json.loads(part.text)
    for name in SETTINGS.get(case.cause, ()):
        steps = ALLOWANCES if name == ALLOWANCE else TRIGGERS
        higher = next((step for step in steps if step > now[name]), None)
        if higher is not None:
            what = say(_SETTING[name], case.language).format(old=now[name], new=higher)
            more = int(higher - now[name]) if name == ALLOWANCE else 0
            yield with_text(part, f"{canonical_json({**now, name: higher})}\n", what, more)


# ---------- when a skill is used ----------


@dataclass(frozen=True, slots=True)
class Phrases:
    """More words that call for a skill, all with one meaning, in both languages. `against` are the
    words that sound like it and speak of something else. Without them a wide phrase takes requests
    that were right before, so both come together as one change."""

    # What they all mean, for a person.
    meaning: Say
    english: tuple[str, ...]
    greek: tuple[str, ...]
    against: tuple[str, ...] = ()

    @property
    def lines(self) -> Mapping[str, tuple[str, ...]]:
        """The lines of the header that get them."""
        return {"triggers-en": self.english, "triggers-el": self.greek, "not-for": self.against}


# The phrases about a red check were written by somebody who had not seen the requests on which they
# were measured afterwards, once (docs/PILOT.md, A1). A shorter one, "a check fails" alone, took six
# requests that were right before.
SKILLS: Final[Mapping[str, tuple[str, tuple[Phrases, ...]]]] = {
    FAILED_VERIFICATION: (
        "fix-failing-test",
        (
            Phrases(
                ("a check of the code that is red", "έναν κόκκινο έλεγχο του κώδικα"),
                (
                    "check fails",
                    "check passes",
                    "check is red",
                    "check is broken",
                    "check broke",
                    "lint check fails",
                    "type check fails",
                    "build check fails",
                    "pipeline is red",
                    "build is red",
                ),
                (
                    "έλεγχος αποτυγχάνει",
                    "έλεγχος δεν περνάει",
                    "έλεγχος κόκκινος",
                    "έλεγχος σπασμένος",
                    "lint αποτυγχάνει",
                    "build δεν περνάει",
                    "build κόκκινο",
                    "αποτυχημένος έλεγχος",
                ),
                (
                    "write check fails",
                    "write check",
                    "check whether fails",
                    "check whether",
                    "health check",
                    "show message",
                    "γράψε έλεγχο",
                    "κάνε έλεγχο",
                    "έλεγχος υγείας",
                    "δείξε μήνυμα",
                ),
            ),
        ),
    ),
    MODEL_LIMIT: (
        "find-cause",
        (
            Phrases(
                ("something that was tried several times", "κάτι που δοκιμάστηκε πολλές φορές"),
                ("tried several times",),
                ("το δοκίμασα πολλές φορές",),
            ),
            Phrases(
                ("something that still does not work", "κάτι που ακόμα δεν δουλεύει"),
                ("still does not work",),
                ("ακόμα δεν δουλεύει",),
            ),
        ),
    ),
}
_MEANING: Final[Say] = (
    "Use the skill {skill} also for {meaning}.",
    "Χρησιμοποίησε το skill {skill} και για {meaning}.",
)


def _phrases(case: Case, part: Part) -> Iterator[Draft]:
    name, ready = SKILLS.get(case.cause, ("", ()))
    if part.artifact_id != f"skill.{name}":
        return
    drafts = (with_phrases(part, one, case.language) for one in ready)
    yield from (draft for draft in drafts if draft.files != part.files)


def with_phrases(part: Part, more: Phrases, language: str | None) -> Draft:
    """The skill with all these phrases in its header."""
    text = part.text
    for line, phrases in more.lines.items():
        text = _with_phrases(text, line, phrases)
    name = part.artifact_id.removeprefix("skill.")
    what = say(_MEANING, language).format(skill=name, meaning=say(more.meaning, language))
    return with_text(part, text, what)


def _with_phrases(text: str, name: str, phrases: Sequence[str]) -> str:
    """More phrases at the end of one line of the header. Everything else stays byte for byte. A
    header that is written in another way stays as it is."""

    def longer(line: re.Match[str]) -> str:
        there = {one.strip().casefold() for one in line[2].split(";")}
        new = [phrase for phrase in phrases if phrase.casefold() not in there]
        return f"{line[1]}{'; '.join((line[2], *new))}{line[3]}"

    head, fence, body = text.partition("\n---\n")
    form = re.compile(rf'^(  {name}: ")([^"\\\n]+)(")$', re.MULTILINE)
    return form.sub(longer, head, count=1) + fence + body


# ---------- a line in the prompt ----------

LINES: Final[Mapping[str, tuple[Say, ...]]] = {
    WRONG_PROJECT: (
        (
            "Before the first change, make sure which project is meant, and stay in its folder.",
            "Πριν από την πρώτη αλλαγή βεβαιώσου ποιο project εννοείται, και μείνε στον φάκελό "
            "του.",
        ),
        (
            "When two folders look alike, read their README before you choose one.",
            "Όταν δύο φάκελοι μοιάζουν, διάβασε το README τους πριν διαλέξεις έναν.",
        ),
    ),
    WRONG_TOOL: (
        (
            "Read the lines again right before you change them, and copy the old text from there.",
            "Διάβασε ξανά τις γραμμές αμέσως πριν τις αλλάξεις, και αντίγραψε το παλιό κείμενο "
            "από εκεί.",
        ),
        (
            "When a call of a tool is refused, change the call. The same call fails again.",
            "Όταν απορριφθεί μια κλήση εργαλείου, άλλαξε την κλήση. Η ίδια κλήση θα αποτύχει ξανά.",
        ),
    ),
    CONTEXT_LOSS: (
        (
            "After a summary, read the goal, the project and the open checks before you go on.",
            "Μετά από μια περίληψη διάβασε τον στόχο, το project και τους ανοιχτούς ελέγχους πριν "
            "συνεχίσεις.",
        ),
    ),
    RETRIEVAL_FAILURE: (
        (
            "When a search finds nothing, try another word or list the folder before you say that "
            "something is not there.",
            "Όταν μια αναζήτηση δεν βρει τίποτα, δοκίμασε άλλη λέξη ή δες τα αρχεία του φακέλου "
            "πριν πεις ότι κάτι δεν υπάρχει.",
        ),
    ),
    INVALID_PROVIDER_OUTPUT: (
        (
            "Answer only in the form that was asked for, and look at the answer once more before "
            "you send it.",
            "Απάντα μόνο στη μορφή που ζητήθηκε, και κοίτα την απάντηση άλλη μία φορά πριν τη "
            "στείλεις.",
        ),
    ),
    FAILED_VERIFICATION: (
        (
            "Run the checks of the task before you say that it is done, and repair what fails.",
            "Τρέξε τους ελέγχους της δουλειάς πριν πεις ότι τελείωσε, και διόρθωσε ό,τι "
            "αποτυγχάνει.",
        ),
    ),
    MODEL_LIMIT: (
        (
            "After three tries without progress, stop and say what you know and what is missing.",
            "Μετά από τρεις προσπάθειες χωρίς πρόοδο σταμάτα και πες τι ξέρεις και τι λείπει.",
        ),
    ),
}
_LINE: Final[Say] = ("Say in the prompt: “{line}”", "Γράψε στις οδηγίες: «{line}»")
# As long as a line may be, also when a model writes it.
LINE_LETTERS: Final = 240


def with_line(case: Case, part: Part, line: str) -> Draft:
    """The rule with one more line at its end."""
    before = part.text
    text = f"{before}{'' if before.endswith('\n') or not before else '\n'}- {line}\n"
    return with_text(part, text, say(_LINE, case.language).format(line=line), tokens_in(line))


def tokens_in(line: str) -> int:
    """A careful guess: Greek needs about a token for two letters, and English fewer."""
    return len(line) // 2 + 2


def _lines(case: Case, part: Part) -> Iterator[Draft]:
    for both in LINES.get(case.cause, ()):
        # Said in the other language it is the same rule.
        if not any(f"- {line}" in part.text.splitlines() for line in both):
            yield with_line(case, part, say(both, case.language))


_OF_A_KIND: Final = {POLICY: _settings, SKILL: _phrases, RULE: _lines}
