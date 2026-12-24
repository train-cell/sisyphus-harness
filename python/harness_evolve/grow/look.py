"""Look first (plan §10.7, H3): before anything grows, the program is searched for what it has.

A hit ends with a proposal to use it, switch it on, restore it or explain it. Each near miss says
why it is not a hit. Skills are looked for by the curator's own chooser. The other kinds are read
through the curator's words (`Words`), which the kernel tokenizes, so a Greek wish and English
names are searched in one call. A denied right is no gap, so nothing here looks for a way round it.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_memory.curator.catalog import Catalog
from harness_memory.curator.choose import Chooser
from harness_memory.curator.curator import Curator
from harness_memory.curator.desk import DEFAULTS
from harness_memory.curator.shelf import Sources, pages
from harness_memory.curator.words import Word, Words
from harness_protocol.client import KernelClient

from harness_evolve.grow.record import plugins_of
from harness_evolve.switches import is_on

GUIDES: Final = Path(__file__).resolve().parents[3] / "docs" / "guides"
USE: Final = "use"
SWITCH_ON: Final = "switch_on"
EXPLAIN: Final = "explain"
RESTORE: Final = "restore"
PLUGIN: Final = "plugin"


@dataclass(frozen=True, slots=True)
class Named:
    """A thing that the program has, and what it says it does."""

    name: str
    summary: str = ""


@dataclass(frozen=True, slots=True)
class Inventory:
    """What the program has besides its skills and plugins, which the kernel knows. The command
    line gives the tools, the commands and the flags of the program; the guides are read here."""

    tools: tuple[Named, ...] = ()
    commands: tuple[Named, ...] = ()
    flags: tuple[Named, ...] = ()
    guides: tuple[Named, ...] = ()


@dataclass(frozen=True, slots=True)
class Hit:
    kind: str
    name: str
    action: str
    reason: str
    # The artifact id of a plugin, which is what a restore names.
    ref: str = ""


@dataclass(frozen=True, slots=True)
class Near:
    kind: str
    name: str
    reason: str


@dataclass(frozen=True, slots=True)
class Looked:
    hit: Hit | None
    near: tuple[Near, ...]


def look_first(system: KernelClient, app_home: Path, wish: str, inventory: Inventory) -> Looked:
    """The first hit in the order skill, tool, flag, command and guide, and every near miss."""
    sources = Sources(app_home, DEFAULTS, system)
    curator = Curator(sources, system)
    catalog = Catalog(sources.read(), curator.accounts(), curator.put_away())
    words = Words(system)
    chosen = Chooser(catalog, words).choose(wish)
    if chosen.skill:
        skill = Hit("skill", chosen.skill, USE, chosen.reason)
        return Looked(skill, ())
    candidates = [*_plugins_of(system, app_home), *_candidates(inventory)]
    said = words.of([wish, *(f"{one.name} {one.summary}" for _, one, _, _ in candidates)])
    wanted = _wanted(wish, said[0])
    hit: Hit | None = None
    near: list[Near] = []
    for (kind, named, action, ref), found in zip(candidates, said[1:], strict=True):
        if not wanted:
            break
        covered, missing = _compare(wanted, found)
        if not covered:
            continue
        if missing:
            near.append(Near(kind, named.name, _says(covered, missing)))
            continue
        if kind == "flag" and is_on(system, named.name):
            near.append(Near(kind, named.name, "it is switched on already"))
            continue
        if hit is None:
            hit = Hit(kind, named.name, action, _says(covered, []), ref)
        else:
            near.append(Near(kind, named.name, "another thing of the program answers it too"))
    return Looked(hit, tuple(near))


def _plugins_of(system: KernelClient, app_home: Path) -> list[tuple[str, Named, str, str]]:
    """The plugins that this program grew and the store has now: live ones are used, archived ones
    are put back by the owner. A plugin that the store does not know is not a hit."""
    notes = plugins_of(app_home)
    if not notes:
        return []
    live = {
        one["artifact_id"]
        for one in pages(system, "store.list_artifacts")
        if one["current_sha256"] is not None
    }
    # The kernel lists the ids of the archived plugins (test_restore proves it with a real archive).
    archived = {str(one) for one in pages(system, "store.list_organs")}
    found: list[tuple[str, Named, str, str]] = []
    for artifact_id, note in notes.items():
        named = Named(str(note["capability"]))
        if artifact_id in live:
            found.append((PLUGIN, named, USE, artifact_id))
        elif artifact_id in archived:
            found.append((PLUGIN, named, RESTORE, artifact_id))
    return found


def _candidates(inventory: Inventory) -> list[tuple[str, Named, str, str]]:
    """The things to compare with the wish, in the order in which the kinds are preferred."""
    ordered = [
        *(("tool", one, USE, "") for one in inventory.tools),
        *(("flag", one, SWITCH_ON, "") for one in inventory.flags),
        *(("command", one, EXPLAIN, "") for one in inventory.commands),
        *(("guide", one, EXPLAIN, "") for one in inventory.guides),
    ]
    return ordered


def named_by(system: KernelClient, wish: str, names: Sequence[str]) -> list[str]:
    """The names that the wish says in full, in the order given: every word of the wish is in the
    name, the same comparison that `look_first` makes with the programs of the inventory."""
    if not names or not wish.strip():
        return []
    said = Words(system).of([wish, *names])
    wanted = _wanted(wish, said[0])
    if not wanted:
        return []
    named: list[str] = []
    for name, found in zip(names, said[1:], strict=True):
        covered, missing = _compare(wanted, found)
        if covered and not missing:
            named.append(name)
    return named


def _wanted(wish: str, said: Sequence[Word]) -> list[tuple[str, Word]]:
    """The words of the wish that say something, each with the spelling the person wrote. The
    kernel gives words without accents, so the spelling is taken from the text when they line up."""
    typed = re.findall(r"\w+", wish)
    shown = typed if len(typed) == len(said) else [word.text for word in said]
    pairs = list(zip(shown, said, strict=True))
    return [pair for pair in pairs if not pair[1].is_filler] or pairs


def _compare(
    wanted: Sequence[tuple[str, Word]], found: Sequence[Word]
) -> tuple[list[str], list[str]]:
    """The words of the wish that the thing has, and the ones that it does not have."""
    forms = {form for word in found for form in word.forms}
    covered = [shown for shown, word in wanted if word.forms & forms]
    missing = [shown for shown, word in wanted if not word.forms & forms]
    return covered, missing


def _says(covered: Sequence[str], missing: Sequence[str]) -> str:
    said = f"it says {', '.join(dict.fromkeys(covered))}"
    if not missing:
        return said
    return f"{said}, but not {', '.join(dict.fromkeys(missing))}"


def guides_in(folder: Path) -> tuple[Named, ...]:
    """Each guide of the program, by its file name and its first heading."""
    found = []
    for path in sorted(folder.glob("*.md")):
        heading = next(
            (line.lstrip("# ").strip() for line in path.read_text().splitlines() if line.strip()),
            "",
        )
        found.append(Named(path.name, heading))
    return tuple(found)
