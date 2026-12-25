"""One change and no second one (plan §10.1 step 4, H10 "Experiment").

Whoever makes a change says what it is. This looks at the files instead: two versions are compared,
and every place in which they differ is named. More than one place is refused, also when the second
one stands in a header, in a setting beside the first one, or in a file that nobody mentioned.
"""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Mapping
from typing import Any, Final

from harness_memory.errors import MemoryFailure
from harness_memory.vault import header

from harness_evolve.errors import EvolveFailure

TWO_CHANGES: Final = "ERR_TWO_CHANGES"
NO_CHANGE: Final = "ERR_NO_CHANGE"
# When a skill is used, and when it is not, is one thing, in two languages.
WHEN: Final = frozenset(
    {"description", "metadata/triggers-en", "metadata/triggers-el", "metadata/not-for"}
)


def the_one_change(before: Mapping[str, bytes], after: Mapping[str, bytes]) -> str:
    """The place of the change, such as `compaction.json: trigger_ratio`."""
    places = places_of(before, after)
    if not places:
        raise EvolveFailure(NO_CHANGE, "both versions are the same")
    if len(places) > 1:
        raise EvolveFailure(
            TWO_CHANGES,
            f"one candidate has one change, and this one has {len(places)}: {'; '.join(places)}",
        )
    return places[0]


def places_of(before: Mapping[str, bytes], after: Mapping[str, bytes]) -> list[str]:
    """Every place in which two versions differ. A part that is new as a whole is one."""
    if not before:
        return ["a new part"] if after else []
    found: list[str] = []
    for path in sorted({*before, *after}):
        old, new = before.get(path), after.get(path)
        if old == new:
            continue
        if old is None or new is None:
            found.append(f"{path}: {'new' if old is None else 'gone'}")
        elif path.endswith(".json"):
            found += [f"{path}: {place}" for place in _members(old, new)]
        elif path.rsplit("/", 1)[-1] == "SKILL.md":
            found += [f"{path}: {place}" for place in _of_a_skill(old, new)]
        else:
            found += [f"{path}: {place}" for place in _lines(old, new)]
    return found


def _members(old: bytes, new: bytes) -> list[str]:
    try:
        return sorted(_differ(json.loads(old), json.loads(new), ""))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return ["the whole file"]


def _differ(old: Any, new: Any, place: str) -> list[str]:
    if isinstance(old, dict) and isinstance(new, dict):
        gone = object()
        return [
            deeper
            for name in {*old, *new}
            for deeper in _differ(old.get(name, gone), new.get(name, gone), f"{place}/{name}")
        ]
    # True and 1 are equal in Python and are not the same setting.
    same = type(old) is type(new) and old == new
    return [] if same else [place.lstrip("/") or "the whole file"]


def _of_a_skill(old: bytes, new: bytes) -> list[str]:
    try:
        (head, body), (new_head, new_body) = (header.split(text.decode()) for text in (old, new))
        members, new_members = _flat(header.read(head)), _flat(header.read(new_head))
    except (UnicodeDecodeError, MemoryFailure):
        return ["the whole file"]
    names = {
        name for name in {*members, *new_members} if members.get(name) != new_members.get(name)
    }
    found = ["when it is used"] if names & WHEN else []
    found += sorted(names - WHEN)
    if body != new_body:
        found.append("its steps")
    if not found:
        # Only the writing of the header differs, such as a comment.
        found.append("its header")
    return found


def _flat(members: Mapping[str, Any]) -> dict[str, Any]:
    """The members of the header, and those below `metadata` under names that no other has."""
    flat = dict(members)
    try:
        [line] = flat["metadata"]
        inner = json.loads(line)
    except (KeyError, ValueError, TypeError):
        # intentionally ignored: it has no members of its own, so it counts as one text
        return flat
    if isinstance(inner, dict):
        del flat["metadata"]
        flat |= {f"metadata/{name}": value for name, value in inner.items()}
    return flat


def _lines(old: bytes, new: bytes) -> list[str]:
    """A line that came, or one that took the place of another, is one change."""
    try:
        before, after = (Counter(text.decode().splitlines()) for text in (old, new))
    except UnicodeDecodeError:
        return ["the whole file"]
    came = [line for line in (after - before).elements() if line.strip()]
    went = [line for line in (before - after).elements() if line.strip()]
    if not came and not went:
        return ["the order or the spaces of its lines"]
    return [f"line {number}" for number in range(1, max(len(came), len(went)) + 1)]
