"""Look first (plan §10.7, H3): before anything grows, the program is searched for what it has.

A hit ends with a proposal to use it, switch it on, bring it back or explain it. Each near miss says
why it is not a hit. Skills are looked for by the curator's own chooser. The other kinds are read
through the curator's words (`Words`), which the kernel tokenizes, so a Greek wish and English
names are searched in one call. A denied right is no gap, so nothing here looks for a way round it.

One word says little: `count` stands in the description of a switch that counts something else. So a
description is a hit with two words of the wish and more, and a single word has to be in the name.
The owner can say that a hit is not what they mean (`grow --new`).

A tool pack says in its own `tools.json` what it can do, whoever has made it. That is read, and not
a note of ours, so nothing that a person has said is kept for it.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_memory.curator.catalog import Catalog
from harness_memory.curator.choose import Chooser
from harness_memory.curator.curator import Curator
from harness_memory.curator.desk import DEFAULTS
from harness_memory.curator.shelf import Sources
from harness_memory.curator.words import Word, Words
from harness_memory.errors import MemoryFailure
from harness_memory.vault.files import read_below
from harness_protocol.client import KernelClient

from harness_evolve.grow import words as texts
from harness_evolve.observe.examples import GREEK
from harness_evolve.propose.operators import say
from harness_evolve.propose.part import PAGE, listed
from harness_evolve.switches import is_on

GUIDES: Final = Path(__file__).resolve().parents[3] / "docs" / "guides"
USE: Final = "use"
SWITCH_ON: Final = "switch_on"
EXPLAIN: Final = "explain"
# The owner has turned it off, so only the owner turns it on.
TURN_ON: Final = "turn_on"
# Nobody used it, so it was put away.
RESTORE: Final = "restore"
PLUGIN: Final = "plugin"
_COMMANDS: Final = {
    (PLUGIN, TURN_ON): "plugin on {ref}",
    (PLUGIN, RESTORE): "plugins restore {ref}",
    ("flag", SWITCH_ON): "flags set {name} on",
    ("command", EXPLAIN): "{name} --help",
}
TOOLS: Final = "tools.json"
# Without its ending "notes" is the same word, and "not" says nothing about a thing.
_NOT: Final = "not"
# What a wish is about never is that it is a tool: "a tool that counts" says only "counts".
_OF_EVERY_WISH: Final = frozenset(
    {"tool", "tools", "plugin", "plugins", "εργαλειο", "εργαλεια", "προσθετο", "προσθετα"}
)


@dataclass(frozen=True, slots=True)
class Named:
    """A thing that the program has, and what it says it does."""

    name: str
    summary: str = ""
    # What a Greek person calls it, and the sentence for them. Empty: nobody has written one.
    called: str = ""
    greek: str = ""

    def says(self, language: str | None) -> str:
        """The sentence for this person."""
        return ((self.greek if language == GREEK else "") or self.summary).rstrip(".")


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
    # The artifact id of a plugin.
    ref: str = ""

    @property
    def command(self) -> str:
        """What the owner types to have it, without the name of the program. Empty: nothing."""
        form = _COMMANDS.get((self.kind, self.action), "")
        return form.format(name=self.name, ref=self.ref)


@dataclass(frozen=True, slots=True)
class Near:
    kind: str
    name: str
    reason: str
    # So many words of the wish are in it.
    covered: int = 0


@dataclass(frozen=True, slots=True)
class Looked:
    hit: Hit | None
    near: tuple[Near, ...]

    @property
    def nearest(self) -> Near | None:
        """What a person may have meant. One word that is the same says nothing."""
        close = [one for one in self.near if one.covered > 1]
        return max(close, key=lambda one: one.covered) if close else None


def look_first(
    system: KernelClient,
    app_home: Path,
    wish: str,
    inventory: Inventory,
    language: str | None = None,
) -> Looked:
    """The first hit in the order skill, plugin, tool, flag, command and guide, and every near
    miss. The reasons are for the person, in their language."""
    sources = Sources(app_home, DEFAULTS, system)
    curator = Curator(sources, system)
    catalog = Catalog(sources.read(), curator.accounts(), curator.put_away())
    words = Words(system)
    chosen = Chooser(catalog, words).choose(wish)
    if chosen.skill:
        named = Named(chosen.skill)
        return Looked(Hit("skill", named.name, USE, _is_there("skill", named, USE, language)), ())
    candidates = [*_packs_in(system, app_home), *_candidates(inventory)]
    things = [one for _, one, _, _ in candidates]
    texts_of = [f"{one.name} {one.summary} {one.called} {one.greek}" for one in things]
    said = words.of([wish, *texts_of])
    names = words.of([f"{one.name} {one.called}" for one in things])
    wanted = _wanted(wish, said[0])
    hit: Hit | None = None
    near: list[Near] = []
    for (kind, named, action, ref), found, name in zip(candidates, said[1:], names, strict=True):
        covered, missing = _compare(wanted, found)
        if not covered:
            continue
        is_enough = len({word.text for _, word in wanted}) > 1 or not _compare(wanted, name)[1]
        if missing or not is_enough:
            near.append(Near(kind, named.name, _says(covered, missing, language), len(covered)))
            continue
        if kind == "flag" and is_on(system, named.name):
            action = USE
        if hit is None:
            hit = Hit(kind, named.name, action, _is_there(kind, named, action, language, ref), ref)
        else:
            near.append(Near(kind, named.name, say(texts.ANOTHER, language)))
    return Looked(hit, tuple(near))


def _packs_in(system: KernelClient, app_home: Path) -> list[tuple[str, Named, str, str]]:
    """The tools of every tool pack that is in use or put away. One in use is used. One that was put
    away comes back with a command of the owner, and which one says who has put it away."""
    store = app_home / "store"
    found: list[tuple[str, Named, str, str]] = []
    for artifact_id, sha256 in listed(system):
        if sha256 is not None:
            tools = _tools_of(store / "artifacts", artifact_id)
            found += [(PLUGIN, one, USE, artifact_id) for one in tools]
    cursor = None
    while True:
        page = system.call("store.list_organs", {"limit": PAGE, "cursor": cursor})
        for artifact_id in page["items"]:
            action = TURN_ON if artifact_id in page["disabled"] else RESTORE
            tools = _tools_of(store / "archives", artifact_id)
            found += [(PLUGIN, one, action, artifact_id) for one in tools]
        cursor = page["next_cursor"]
        if cursor is None:
            return found


def _tools_of(root: Path, artifact_id: str) -> list[Named]:
    """What a pack says that it can do. A part without readable tools has nothing to find here."""
    try:
        text, _ = read_below(root, f"{artifact_id}/live/{TOOLS}")
        told = json.loads(text)
        return [Named(str(one["name"]), str(one["description"])) for one in told]
    except (MemoryFailure, ValueError, KeyError, TypeError):
        return []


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
    telling = [pair for pair in pairs if not pair[1].is_filler] or pairs
    return [pair for pair in telling if pair[1].text not in _OF_EVERY_WISH] or telling


def _compare(
    wanted: Sequence[tuple[str, Word]], found: Sequence[Word]
) -> tuple[list[str], list[str]]:
    """The words of the wish that the thing has, and the ones that it does not have."""
    telling = (word for word in found if not word.is_filler and word.text != _NOT)
    forms = {form for word in telling for form in word.forms}
    covered = [shown for shown, word in wanted if word.forms & forms]
    missing = [shown for shown, word in wanted if not word.forms & forms]
    return covered, missing


def _is_there(kind: str, named: Named, action: str, language: str | None, ref: str = "") -> str:
    text = say(texts.IS_THERE[(kind, action)], language)
    return text.format(name=named.name, summary=named.says(language), ref=ref)


def _says(covered: Sequence[str], missing: Sequence[str], language: str | None) -> str:
    said, but = (", ".join(dict.fromkeys(some)) for some in (covered, missing))
    if not missing:
        return say(texts.SAYS, language).format(covered=said)
    return say(texts.SAYS_BUT, language).format(covered=said, missing=but)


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
