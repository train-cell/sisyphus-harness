"""What a night has found and leaves to the person (plan §13, function 4 "missing capabilities and
pruning proposals"): an ability that was missing again and again, a work that the person asks for
every day and that a job could do, and plugins to put away or that say the same. All are looked up
and never changed here. `curate.py` says each of them once.

A name goes to a phone only when the harness or the person has given it. What a plugin of somebody
else is called is that person's text, so it is counted, and its name and words stay at the computer.
A missing tool has the name by which the model asked for it. The kernel keeps such a name only when
it is a few words with `_` between them, and it stands in quotation marks. The words that the person
asks for every day are theirs, so such works are only counted.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any, Final

from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.grow.job import could_grow
from harness_evolve.homeostasis import Homeostasis
from harness_evolve.homeostasis.account import read
from harness_evolve.observe.cases import GAP, open_cases

Json = dict[str, Any]
TOOL: Final = "tool:"
HABIT: Final = "habit:"
# Who has given a name that may be said (`origin` of the manifest).
OURS: Final = ("harness", "human")

SAYS: Final[dict[str, tuple[str, str]]] = {
    "put_away": (
        "Plugins that you may want to put away: {names}. {command} plugins says why, and {command} "
        "plugins archive NAME puts one away.",
        "Πρόσθετα που ίσως θέλεις να βάλεις στην άκρη: {names}. Το {command} plugins λέει γιατί, "
        "και με {command} plugins archive ΟΝΟΜΑ μπαίνει ένα στην άκρη.",
    ),
    "take_back": (
        "Learned lines that never had room, and yours to take back: {count}. {command} plugins "
        "shows them.",
        "Μαθημένες γραμμές που δεν βρήκαν ποτέ χώρο, και μπορείς να τις πάρεις πίσω: {count}. Θα "
        "τις δεις με {command} plugins.",
    ),
    "alike": (
        "Plugins that say nearly the same: {names}. {command} plugins shows them.",
        "Πρόσθετα που λένε σχεδόν το ίδιο: {names}. Θα τα δεις με {command} plugins.",
    ),
    "missing": (
        "Missing in two tasks or more: {names}. {command} grow makes a tool for it, and the tool "
        "waits for your yes.",
        "Έλειψε σε δύο ή περισσότερες εργασίες: {names}. Με {command} grow φτιάχνεται ένα "
        "εργαλείο, και περιμένει το ναι σου.",
    ),
    "habit": (
        "Work that you ask for at the same time again and again, and that a job could do: {count}. "
        "{command} grow --job offers it, and nothing runs before your yes.",
        "Δουλειές που ζητάς ξανά και ξανά την ίδια ώρα, και θα μπορούσαν να γίνονται μόνες τους: "
        "{count}. Τις προτείνει το {command} grow --job, και τίποτα δεν τρέχει πριν πεις ναι.",
    ),
    "in_the_way": (
        "Something that the harness cannot do was in the way in two tasks or more: {count}. The "
        "page Learn, Gaps names it.",
        "Κάτι που το harness δεν μπορεί να κάνει στάθηκε εμπόδιο σε δύο ή περισσότερες εργασίες: "
        "{count}. Η σελίδα Μάθηση, Κενά το ονομάζει.",
    ),
}
_STRANGERS: Final = (
    ("one of somebody else", "{} of somebody else"),
    ("ένα κάποιου άλλου", "{} άλλων"),
)
_BOTH: Final = ("{} and {}", "{} και {}")
_QUOTED: Final = ("“{}”", "«{}»")


def abilities(system: KernelClient, clock: Clock) -> list[Json]:
    """The abilities that were missing in two tasks of the last 30 days, the most often first."""
    cases = [one for one in open_cases(system, clock).cases if one.kind == GAP]
    return [{"key": str(case.at), "times": case.independent} for case in cases]


def habits(system: KernelClient, app_home: Path, clock: Clock, zone: str | None) -> list[Json]:
    """The works of the person that a job could do, and for which none was offered yet."""
    if zone is None:
        return []
    cases = could_grow(system, app_home, clock, zone)
    return [{"key": f"{HABIT}{one.case_id}", "times": one.independent} for one in cases]


def plugins(system: KernelClient, app_home: Path, clock: Clock) -> list[Json] | None:
    """What the review of the plugins leaves to the person. None while its switch is off."""
    review = Homeostasis(system, app_home, clock).accounts()
    if not review.switched_on:
        return None
    ours = {
        one.organ_id
        for one in read(system, app_home, clock.now()).accounts
        if one.provenance in OURS
    }
    return [
        {
            "key": " ".join((one.kind, *named)),
            "kind": one.kind,
            # Null stands for a plugin of somebody else.
            "names": [name if name in ours else None for name in named],
        }
        for one in review.proposals
        for named in [(one.organ_id, *one.with_)]
    ]


def told(news: Sequence[Mapping[str, Any]], language: int) -> Iterator[tuple[str, list[str], int]]:
    """The sentences that `news` needs, each with its names and with how many there are."""
    by_kind: dict[str, list[list[str | None]]] = {"archive": [], "undo": [], "merge": []}
    for one in news:
        if (kind := one.get("kind")) in by_kind:
            by_kind[kind].append(one["names"])
    away = [names[0] for names in by_kind["archive"]]
    yield "put_away", _with_strangers(away, language), len(away)
    yield "take_back", [], len(by_kind["undo"])
    pairs = [
        _BOTH[language].format(*(name or _STRANGERS[language][0] for name in names))
        for names in by_kind["merge"]
    ]
    yield "alike", pairs, len(pairs)
    gaps = [str(one["key"]) for one in news if "kind" not in one]
    tools = [gap.removeprefix(TOOL) for gap in gaps if gap.startswith(TOOL)]
    yield "missing", [_QUOTED[language].format(name) for name in tools], len(tools)
    habit = sum(gap.startswith(HABIT) for gap in gaps)
    yield "habit", [], habit
    yield "in_the_way", [], len(gaps) - len(tools) - habit


def _with_strangers(names: Sequence[str | None], language: int) -> list[str]:
    ours = [name for name in names if name is not None]
    count = len(names) - len(ours)
    one, many = _STRANGERS[language]
    return ours if count == 0 else [*ours, one if count == 1 else many.format(count)]
