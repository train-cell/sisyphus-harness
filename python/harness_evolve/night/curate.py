"""What the curator does in a night (plan §9.1, §9.3): one look at the skills, and the tidying of
the notes. The rules are those of the memory program (`harness_memory.curator`). Here stands when it
works, and what the person hears of it, together with what the night has found and leaves to the
person (plan §13, function 4; `found.py`).

    skills   marks what nobody has used for 14 days and puts away what nobody has used for 30, or
             proposes that. Where nobody has counted the use for so long it does neither. The
             plugins that the review before it would put away or make one are told with them
    notes    proposes one note for two that say the same, and a fact for what dated notes repeat.
             It writes nothing else, and leaves the night to others when a limit of the owner is
             nearly used up
    observe  tells an ability that was missing in two tasks, after its look at them

What came of it stands in `evals/curator/<day>.json` of the home, with one sentence in English and
in Greek. The sentence has only what is new since the night before, so nobody hears the same each
morning. There is no word of a note or of a conversation in it.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Final

from harness_memory.curator import Consolidator, Curator, Sources
from harness_memory.curator.desk import DEFAULTS
from harness_memory.distill.place import keep
from harness_memory.vault import Index, Vault
from harness_protocol.brand_generated import COMMAND
from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock, utc_text
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.routine import zone_here
from harness_evolve.night import found as ways
from harness_evolve.night.book import DAY
from harness_evolve.observe import Observer

Json = dict[str, Any]
FORMAT: Final = "curator/1"
FOLDER: Final = Path("evals") / "curator"
SKILLS: Final = "skills"
NOTES: Final = "notes"
PLUGINS: Final = "plugins"
GAPS: Final = "gaps"
# What comes and goes is told once in so many days.
SILENT: Final = timedelta(days=30)
# From this part of a limit on, the rest of it is for the person.
NEARLY: Final = 0.85
# So many names stand in one sentence.
NAMED: Final = 5

_SAYS: Final[dict[str, tuple[str, str]]] = {
    "archived": (
        "Put away, because nobody used it for 30 days: {names}. {command} skills restore NAME "
        "brings one back.",
        "Μπήκαν στην άκρη, γιατί κανείς δεν τα χρησιμοποίησε για 30 μέρες: {names}. Με "
        "{command} skills restore ΟΝΟΜΑ γυρίζει ένα πίσω.",
    ),
    "stale": (
        "Not used for 14 days: {names}. After 30 days the harness puts a skill away or asks you, "
        "and {command} skills lock NAME keeps it.",
        "Χωρίς χρήση για 14 μέρες: {names}. Μετά από 30 μέρες το harness βάζει ένα skill στην "
        "άκρη ή σε ρωτά, και με {command} skills lock ΟΝΟΜΑ μένει.",
    ),
    "archive": (
        "Not used for 30 days, and yours to decide: {names}. {command} skills archive NAME puts "
        "one away.",
        "Χωρίς χρήση για 30 μέρες, και το αποφασίζεις εσύ: {names}. Με {command} skills archive "
        "ΟΝΟΜΑ μπαίνει ένα στην άκρη.",
    ),
    "merge": (
        "These skills say nearly the same: {names}.",
        "Αυτά τα skills λένε σχεδόν το ίδιο: {names}.",
    ),
    "notes": (
        "Notes that wait for your yes, made of what stood there twice: {count}. See them with "
        "{command} memory.",
        "Σημειώσεις που περιμένουν το ναι σου, από όσα υπήρχαν δύο φορές: {count}. Θα τις δεις "
        "με {command} memory.",
    ),
    "contradictions": (
        "Pairs of notes that contradict each other: {count}. Their names stand in {file}.",
        "Ζευγάρια σημειώσεων που αντιφάσκουν: {count}. Τα ονόματά τους είναι στο {file}.",
    ),
    **ways.SAYS,
}


def look_at_skills(system: KernelClient, app_home: Path, clock: Clock, night: str) -> Json:
    """One look of the curator, once the work that has ended is counted."""
    book = _Book(app_home, night)
    if not system.call("guards.killswitch_status")["evolution_enabled"]:
        # A skill that is marked or put away is a change that the harness makes by itself.
        return book.write(SKILLS, _skipped(clock, "the owner has switched changes off"))
    # Its own switch says whether it looks. It keeps codes and numbers, and no words.
    Observer(system, clock).look()
    review = Curator(Sources(app_home, DEFAULTS, system), system).look(clock.now())
    if (waiting := ways.plugins(system, app_home, clock)) is not None:
        book.write(PLUGINS, {"at_utc": utc_text(clock.now()), "open": book.news(PLUGINS, waiting)})
    before = [(one["kind"], one["skills"]) for one in book.earlier(SKILLS, "proposals")]
    return book.write(
        SKILLS,
        {
            "at_utc": utc_text(clock.now()),
            "skipped": "",
            "looked_at": len(review.accounts),
            "uncounted": None if review.uncounted is None else asdict(review.uncounted),
            # A look that is repeated in the same night takes no step again, and forgets none.
            "steps": [*book.own(SKILLS, "steps"), *map(asdict, review.steps)],
            "proposals": [
                {**asdict(one), "is_new": (one.kind, one.skills) not in before}
                for one in review.proposals
            ],
            "problems": [asdict(problem) for problem in review.problems],
        },
    )


def tidy_notes(system: KernelClient, app_home: Path, clock: Clock, night: str) -> Json:
    """The tidying of the notes of each project. It asks the kernel by itself whether somebody
    needs the computer, and stops then."""
    book = _Book(app_home, night)
    if near := limit_nearly_used(system):
        return book.write(NOTES, _skipped(clock, f"{near} is nearly used up"))
    vault = Vault(app_home, Index(system))
    # A note that a person has written by hand is known only after this.
    vault.refresh()
    done = {
        project: Consolidator(vault, system).run(project)
        for project in sorted(vault.index.projects())
    }
    before = book.earlier(NOTES, "contradictions")
    pairs = [pair for one in done.values() for pair in one.contradictions]
    proposed = [note for one in done.values() for note in one.proposed]
    return book.write(
        NOTES,
        {
            "at_utc": utc_text(clock.now()),
            "skipped": "; ".join(sorted({one.skipped for one in done.values() if one.skipped})),
            "projects": len(done),
            "looked_at": sum(one.looked_at for one in done.values()),
            "proposed": sorted({*book.own(NOTES, "proposed"), *proposed}),
            "contradictions": pairs,
            "new_contradictions": sum(pair not in before for pair in pairs),
            "problems": [asdict(problem) for one in done.values() for problem in one.problems],
        },
    )


def tell_missing(system: KernelClient, app_home: Path, clock: Clock, night: str) -> Json:
    """The abilities that were missing in two tasks, and the works for which a job could be offered.
    The look of the observer comes before it."""
    book = _Book(app_home, night)
    found = ways.abilities(system, clock) + ways.habits(system, app_home, clock, zone_here())
    missing = book.news(GAPS, found)
    return book.write(GAPS, {"at_utc": utc_text(clock.now()), "open": missing})


def limit_nearly_used(system: KernelClient) -> str:
    """The limit of the owner for a day or a month of which little is left, or "". Where nothing is
    allowed at all, nothing can come near."""
    now = system.call(
        "guards.owner_budget", {"provider_id": "none", "tokens_high": 0, "cost_usd_high": 0}
    )
    limits = {one["path"]: one["value"] for one in now["limits"]}
    for span in ("day", "month"):
        total = now[span]
        tokens = sum(total[f"{kind}_tokens"] for kind in ("reserved", "settled", "uncertain"))
        for name, spent in (("max_tokens", tokens), ("max_cost_usd", total["cost_known_usd"])):
            most = limits.get(f"/{span}/{name}") or 0
            if most > 0 and spent >= NEARLY * most:
                return f"/{span}/{name}"
    return ""


def _skipped(clock: Clock, why: str) -> Json:
    return {"at_utc": utc_text(clock.now()), "skipped": why}


class _Book:
    """What this night has brought, and what the night before it had said already."""

    def __init__(self, app_home: Path, night: str) -> None:
        if DAY.fullmatch(night) is None:
            raise EvolveFailure("ERR_NIGHT", "a night is named by its day, as 2026-12-27")
        self._folder = app_home / FOLDER
        self._night = night
        self._told = _read(self._folder / f"{night}.json")

    def own(self, part: str, name: str) -> list[Any]:
        return _list_in(self._told, part, name)

    def earlier(self, part: str, name: str) -> list[Any]:
        """What the last night before this one that has looked at it knew."""
        for place in sorted(self._folder.glob("*.json"), reverse=True):
            if place.stem < self._night:
                told = _read(place)
                if name in _part_of(told, part):
                    return _list_in(told, part, name)
        return []

    def news(self, part: str, open_now: Sequence[Json]) -> list[Json]:
        """Each with whether the person has to hear of it. What stood there at the last look is
        known, and so is what was told lately and was gone in between."""
        known = [one["key"] for one in self.earlier(part, "open")]
        since = (date.fromisoformat(self._night) - SILENT).isoformat()
        for place in self._folder.glob("*.json"):
            if since <= place.stem < self._night:
                known += [
                    one["key"] for one in _list_in(_read(place), part, "open") if one["is_new"]
                ]
        return [{**one, "is_new": one["key"] not in known} for one in open_now]

    def write(self, part: str, what: Json) -> Json:
        told = {SKILLS: None, NOTES: None, **self._told, part: what}
        told |= {"format": FORMAT, "night": self._night}
        file = FOLDER / f"{self._night}.json"
        told["said"] = {
            language: _sentence(told, at, str(file)) for at, language in enumerate(("en", "el"))
        }
        self._folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        keep(self._folder / f"{self._night}.json", told)
        self._told = told
        return told


def _sentence(told: Json, language: int, file: str) -> str:
    """What is new, or "" when nothing is."""
    steps = [one for one in _list_in(told, SKILLS, "steps") if one["is_unused"]]
    ended = {one["skill"]: one["now"] for one in steps}
    asked = [one for one in _list_in(told, SKILLS, "proposals") if one["is_new"]]
    found: list[tuple[str, Json]] = [
        (
            state,
            {"names": _names([skill for skill, now in ended.items() if now == state], language)},
        )
        for state in ("archived", "stale")
    ]
    waiting = [skill for one in asked if one["kind"] == "archive" for skill in one["skills"]]
    alike = [one["skills"] for one in asked if one["kind"] == "merge"]
    joined = ("{} and {}", "{} και {}")[language]
    pairs = [joined.format(*map(_name, pair)) for pair in alike]
    found += [
        ("archive", {"names": _names(waiting, language)}),
        ("merge", {"names": _listed(pairs, language)}),
        ("notes", {"count": len(_list_in(told, NOTES, "proposed"))}),
        ("contradictions", {"count": _part_of(told, NOTES).get("new_contradictions", 0)}),
    ]
    news = [
        one for part in (PLUGINS, GAPS) for one in _list_in(told, part, "open") if one["is_new"]
    ]
    found += [
        (code, {"names": _listed(names, language), "count": count})
        for code, names, count in ways.told(news, language)
    ]
    return " ".join(
        _SAYS[code][language].format(command=COMMAND, file=file, **words)
        for code, words in found
        if any(words.values())
    )


def _name(skill: str) -> str:
    return skill.removeprefix("skill.")


def _names(skills: Sequence[str], language: int) -> str:
    return _listed([_name(skill) for skill in skills], language)


def _listed(words: Sequence[str], language: int) -> str:
    more = len(words) - NAMED
    shown = ", ".join(words[:NAMED])
    return shown if more <= 0 else shown + (" and {} more", " και {} ακόμα")[language].format(more)


def _read(place: Path) -> Json:
    try:
        told = json.loads(place.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        # intentionally ignored: a night that nobody can read says nothing, and nothing is decided
        # by it: at worst the person hears something twice
        return {}
    return told if isinstance(told, dict) and told.get("format") == FORMAT else {}


def _part_of(told: Json, part: str) -> Json:
    found = told.get(part)
    return found if isinstance(found, dict) else {}


def _list_in(told: Json, part: str, name: str) -> list[Any]:
    found = _part_of(told, part).get(name)
    return found if isinstance(found, list) else []
