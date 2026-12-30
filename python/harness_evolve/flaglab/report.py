"""What a search says to a person, in English and in Greek, and the same as JSON."""

from __future__ import annotations

import shlex
from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

from harness_evolve.flaglab.bench import ArenaBench, Spent
from harness_evolve.flaglab.search import HARMS, HELPS, SAME, SOLVES_MORE, UNKNOWN, Found, Seen
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Say, say
from harness_evolve.propose.standing import Standing

DEAD: Final = "never_fired"
NOT_TRIED: Final = "not_tried"
YOURS: Final = "yours"

WORDS: Final[dict[str, Say]] = {
    HELPS: ("helps", "βοηθά"),
    HARMS: ("harms", "βλάπτει"),
    SAME: ("no difference", "καμία διαφορά"),
    SOLVES_MORE: ("solves more tasks", "λύνει περισσότερες εργασίες"),
    UNKNOWN: ("not known", "άγνωστο"),
    DEAD: ("never changed anything", "δεν άλλαξε ποτέ τίποτα"),
    NOT_TRIED: ("no room in the budget", "δεν χώρεσε στο όριο"),
    YOURS: ("you have decided", "το έχεις αποφασίσει εσύ"),
}


@dataclass
class Report:
    model_id: str
    standing: Standing
    # The switches of this search.
    asked: tuple[str, ...]
    found: Found = field(default_factory=Found)
    fired: dict[str, int] = field(default_factory=dict)
    attempts: int = 0
    # So many attempts did not say what they used. With one of them nothing is called dead.
    silent: int = 0
    spent: Spent | None = None
    ended_early: str = ""
    candidate_id: str | None = None
    code: str | None = None
    why_none: str = ""
    folder: Path | None = None

    def listen(self, bench: ArenaBench) -> None:
        self.fired = dict(bench.fired)
        self.attempts, self.silent, self.spent = bench.attempts, bench.silent, bench.spent()

    @property
    def dead(self) -> list[str]:
        """Tried, and it has changed nothing in any run. That is known only when every run has said
        what it used."""
        if self.silent or not self.attempts:
            return []
        return [
            flag
            for flag in sorted(self.found.tried)
            if self._was_run(flag) and flag not in self.fired
        ]

    def _was_run(self, flag: str) -> bool:
        return self.found.alone(flag) is not None

    def word(self, flag: str) -> str:
        if flag in self.standing.own:
            return YOURS
        alone = self.found.alone(flag)
        if alone is None:
            return NOT_TRIED
        return DEAD if flag in self.dead else alone.word

    def as_json(self) -> Json:
        found, spent = self.found, self.spent
        return {
            "format": "flag_lab/1",
            "model_id": self.model_id,
            "now": sorted(self.standing.now),
            "switches": [
                {
                    "flag_id": flag,
                    "word": self.word(flag),
                    "fired": self.fired.get(flag, 0),
                    **_numbers(found.alone(flag)),
                }
                for flag in sorted({*self.asked, *self.standing.own})
            ],
            "never_fired": self.dead,
            "comparisons": [
                {
                    "on": sorted(one.on),
                    "against": sorted(one.against),
                    "word": one.word,
                    **_numbers(one),
                }
                for one in found.seen
            ],
            "pairs_not_tried": found.pairs_left,
            "kept": None if found.kept is None else sorted(found.kept),
            "each_one_needed": None if found.kept is None else not found.is_unchecked,
            "against_now": None if found.last is None else found.last.word,
            "ended_early": self.ended_early or None,
            "attempts": self.attempts,
            "attempts_without_account": self.silent,
            "used": None
            if spent is None
            else {
                # All that began, also those of a set that has no room to end.
                "attempts": spent.used.attempts,
                "tokens": spent.used.tokens,
                "cost_usd": spent.used.cost_usd,
                "minutes": round(spent.minutes, 1),
            },
            "candidate_id": self.candidate_id,
            "code": self.code,
            "why_none": self.why_none or None,
        }

    def text(self, language: str = "en") -> str:
        """For a terminal."""

        def told(english: str, greek: str) -> str:
            return say((english, greek), language)

        if self.spent is None:
            # It did not begin, so there is nothing to say about any switch.
            return self.why_none
        flags = sorted({*self.asked, *self.standing.own})
        width = max(map(len, flags))
        lines = [told(f"Switches of {self.model_id}", f"Διακόπτες του {self.model_id}")]
        for flag in flags:
            alone = self.found.alone(flag)
            sign = "●" if flag in self.standing.now else "○"
            word = say(WORDS[self.word(flag)], language)
            lines.append(f"  {sign} {flag:<{width}}  {_percent(alone)}  {word}")
        lines.append("")
        if self.found.pairs_left:
            lines.append(
                told(
                    f"{self.found.pairs_left} pairs were not tried, the budget had no room.",
                    f"{self.found.pairs_left} ζευγάρια δεν δοκιμάστηκαν, δεν χωρούσαν στο όριο.",
                )
            )
        if self.found.is_unchecked:
            lines.append(
                told(
                    "The budget had no room to see whether every switch of the set is needed.",
                    "Το όριο δεν έφτασε για να φανεί αν χρειάζεται κάθε διακόπτης του συνόλου.",
                )
            )
        if self.silent:
            lines.append(
                told(
                    f"{self.silent} runs did not say what they used, so nobody knows which switch "
                    "never changes anything.",
                    f"{self.silent} εκτελέσεις δεν είπαν τι χρησιμοποίησαν, οπότε δεν ξέρουμε "
                    "ποιος διακόπτης δεν αλλάζει ποτέ κάτι.",
                )
            )
        if self.spent is not None and self.spent.used.tokens is not None:
            tokens, minutes = f"{self.spent.used.tokens:,}", f"{self.spent.minutes:.0f}"
            lines.append(
                told(
                    f"{self.spent.used.attempts} attempts, {tokens} tokens, {minutes} minutes.",
                    f"{self.spent.used.attempts} προσπάθειες, {tokens} tokens, {minutes} λεπτά.",
                )
            )
        if self.candidate_id is not None:
            lines.append(
                told(
                    f"Proposed as {self.candidate_id}. The gate decides about it.",
                    f"Προτάθηκε ως {self.candidate_id}. Ο έλεγχος θα αποφασίσει.",
                )
            )
        elif self.why_none:
            lines.append(self.why_none)
        lines += self._by_hand(language)
        return "\n".join(lines)

    def _by_hand(self, language: str) -> list[str]:
        """What the person can do on their own when the change does not go on by itself."""
        last = self.found.last
        if self.candidate_id is not None or last is None or last.word not in (HELPS, SOLVES_MORE):
            return []
        differ, model = sorted(last.on ^ self.standing.now), shlex.quote(self.model_id)
        said = say(("You can set it yourself:", "Μπορείς να το ορίσεις εσύ:"), language)
        return [
            said,
            *(
                f"  flags set {flag} {'on' if flag in last.on else 'off'} --model {model}"
                for flag in differ
            ),
        ]


def _numbers(one: Seen | None) -> Json:
    if one is None:
        return {}
    return {
        "solved": one.solved,
        "attempts": one.attempts,
        "tokens_ratio": one.tokens,
        "lower": one.lower,
        "upper": one.upper,
    }


def _percent(one: Seen | None) -> str:
    """Fewer or more tokens for a solved task."""
    if one is None or one.tokens is None:
        return f"{'-':>6}"
    return f"{(one.tokens - 1) * 100:>+5.0f}%"


def change_text(on: Collection[str], now: Collection[str], language: str) -> str:
    """The change for a person. No name of a model stands in it."""
    come = ", ".join(sorted(set(on) - set(now)))
    go = ", ".join(sorted(set(now) - set(on)))
    parts = [
        say(("on: {}", "ανοίγουν: {}"), language).format(come) if come else "",
        say(("off: {}", "κλείνουν: {}"), language).format(go) if go else "",
    ]
    start = say(
        ("Switches as measured for one model", "Διακόπτες όπως μετρήθηκαν για ένα μοντέλο"),
        language,
    )
    return f"{start}: {'; '.join(part for part in parts if part)}"


def why_none(report: Report, language: str) -> str:
    found = report.found
    if found.kept is None:
        text: Say = (
            "The budget ended before a whole set was found, so nothing is proposed.",
            "Το όριο τελείωσε πριν βρεθεί ολόκληρο σύνολο, οπότε δεν προτείνεται τίποτα.",
        )
    elif found.kept == report.standing.now - _fixed(report.standing):
        text = (
            "Nothing that was tried is better than what is switched on now, so nothing changes.",
            "Τίποτα από όσα δοκιμάστηκαν δεν είναι καλύτερο από ό,τι είναι ανοιχτό τώρα. Δεν "
            "αλλάζει τίποτα.",
        )
    elif found.last is None:
        text = (
            "There was no room left to compare the set with what is switched on now.",
            "Δεν έμεινε χώρος για να συγκριθεί το σύνολο με ό,τι είναι ανοιχτό τώρα.",
        )
    elif found.last.word == HELPS:
        text = (
            "The set is better in these runs, but too few tasks are solved to say how much it "
            "saves at least. So nothing is proposed.",
            "Το σύνολο είναι καλύτερο σε αυτές τις εκτελέσεις, αλλά λύνονται πολύ λίγες εργασίες "
            "για να φανεί πόσα γλιτώνει τουλάχιστον. Γι' αυτό δεν προτείνεται τίποτα.",
        )
    elif found.last.word == SOLVES_MORE:
        text = (
            "The set solves more tasks and saves no tokens. Whether that is worth it, you say.",
            "Το σύνολο λύνει περισσότερα και δεν γλιτώνει tokens. Αν αξίζει, το λες εσύ.",
        )
    else:
        text = (
            "The set is no better than what is switched on now, so nothing is proposed.",
            "Το σύνολο δεν είναι καλύτερο από ό,τι είναι ανοιχτό τώρα. Δεν προτείνεται τίποτα.",
        )
    return say(text, language)


def _fixed(standing: Standing) -> frozenset[str]:
    return frozenset(flag for flag, is_on in standing.own.items() if is_on)
