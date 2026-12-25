"""A new release comes under the overlay, and the way back from it (plan §10.8, §16.2).

The new state is made and tried beside the checkout: a tree of git first, then a folder of its own
in which the checks run. Only a state that has passed them comes into the files of the person, in
one switch, and the state before it stays below `refs/harness/kept/`.
"""

from __future__ import annotations

import contextlib
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError

from harness_evolve.observe.record import Json
from harness_evolve.overlay.checks import Trial, clear
from harness_evolve.overlay.commits import Maker, Own, maker, message_of
from harness_evolve.overlay.memo import held, remember
from harness_evolve.overlay.merged import Conflict, Sides, report, together
from harness_evolve.overlay.names import (
    BASE,
    BRANCH,
    COMING,
    IDENTITY,
    KEPT,
    KEPT_BASE,
    KEPT_TIP,
    LEFT,
    MOST_KEPT,
    TIP,
)
from harness_evolve.overlay.overlay import Overlay, shown
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.source import Release, Source
from harness_evolve.overlay.standing import Look, quiet
from harness_evolve.overlay.switch import Move, Ref, refuse_unsafe

CONFLICTS: Final = "CONFLICTS.md"


@dataclass(frozen=True, slots=True)
class Wish:
    """`onto` and `to` are the two commits that were shown: where the checkout stood, and the
    release. Without them nothing is done, and the answer says what would be."""

    source: str
    # The folder in which the person stands.
    below: Path
    release: str | None = None
    keep_own_ring0: bool = False
    onto: str | None = None
    to: str | None = None


def update(overlay: Overlay, wish: Wish) -> Json:
    with held(overlay.app_home, "update"):
        overlay.first()
        clear(overlay.app_home)
        seen = overlay.ready(wish.onto)
        source = Source.at(overlay.checkout, wish.source, wish.below)
        trial = Trial.new(overlay.app_home)
        hangs_on = f"{COMING}{trial.name}"
        try:
            _forget(overlay.checkout, COMING, most=0)
            release = source.fetch(wish.release, hangs_on)
            if wish.to is not None and release.commit != wish.to:
                raise Refused("ERR_STALE_RELEASE", release.name)
            with maker(overlay.checkout) as make:
                told, new = _joined(overlay, make, seen, release, trial, wish)
            if wish.onto is None or wish.to is None:
                _forget(overlay.checkout, COMING, most=0)
                trial.remove()
                return told
            _name(overlay.checkout, hangs_on, new)
            overlay.tells("lay out")
            trial.lay(overlay.checkout, new)
            trial.check(overlay.tells)
            # That took a long time, and nobody was kept from working here meanwhile.
            overlay.ready(seen.commit)
            _goes(overlay, seen.commit, new, release)
        except BaseException as problem:
            code = problem.code if isinstance(problem, Refused) else ""
            # The person looks at what has failed, or joins the release with the own git, which
            # needs its commits.
            if code != "ERR_RECONCILE_UPDATE":
                _forget(overlay.checkout, COMING, most=0)
            if code not in ("ERR_UPDATE_RED", "ERR_RECONCILE_UPDATE"):
                trial.remove()
            raise
        trial.remove()
        _forget(overlay.checkout, COMING, most=0)
        _forget(overlay.checkout, KEPT, most=MOST_KEPT)
        return {**told, "commit": new}


def _joined(
    overlay: Overlay, make: Maker, seen: Look, release: Release, trial: Trial, wish: Wish
) -> tuple[Json, str]:
    """What comes, and the commit that has it."""
    base = overlay.base()
    assert base is not None
    if release.commit == base:
        raise Refused("ERR_INVALID_SAME", release.name)
    if overlay.comes_from(base, release.commit):
        raise Refused("ERR_INVALID_OLDER", release.name)
    own = overlay.own(seen)
    sides = Sides(overlay.checkout, base, seen.commit, release.commit, own)
    # Whoever has solved the conflicts by hand has joined the release already.
    is_joined = overlay.comes_from(seen.commit, release.commit)
    if is_joined:
        tree = make.git.tree_of(seen.commit)
    else:
        tree, clashes = together(make.git, sides)
        if clashes:
            raise _conflict(sides.conflicts(clashes), release, trial)
    result = make.git.entries(tree)
    paths = overlay.between(seen.commit, tree)
    refuse_unsafe(overlay.checkout, result, paths)
    protected = sides.own_protected(result)
    if protected and not wish.keep_own_ring0:
        more: Json = {"protected": _named(protected)}
        raise Refused("ERR_RING0_OWN", *protected, more=more)
    came_from = overlay.release(base, own)
    told: Json = {
        "onto": seen.commit,
        "to": release.commit,
        "release": release.name,
        "from": came_from,
        "base": base,
        "commits": _count(overlay.checkout, base, release.commit),
        "own": [shown(one) for one in own if one.release is None],
        "paths": paths,
        "protected": _named(protected),
        "notes": overlay.notes.all,
    }
    if is_joined:
        return told, seen.commit
    text = f"The release {release.name} comes under the overlay in the place of {came_from}."
    said = {"release": release.name, "came_from": base}
    message = message_of(f"Update to {release.name}", [text], **said)
    return told, make.commit(tree, [seen.commit, release.commit], message)


def _conflict(found: tuple[Conflict, ...], release: Release, trial: Trial) -> Refused:
    place = trial.folder / CONFLICTS
    report(place, release.name, found)
    files = [
        {
            "path": one.path,
            "kinds": one.kinds,
            "own": [shown(own) for own in one.own],
            "mine": one.mine,
            "theirs": one.theirs,
        }
        for one in found
    ]
    more: Json = {"report": str(place), "to": release.commit, "conflicts": files}
    return Refused("ERR_RECONCILE_UPDATE", *(one.path for one in found), more=more)


def _named(protected: dict[str, tuple[Own, ...]]) -> list[Json]:
    return [{"path": path, "own": [shown(one) for one in own]} for path, own in protected.items()]


def _goes(overlay: Overlay, old: str, new: str, release: Release) -> None:
    base = overlay.base()
    assert base is not None
    kept = f"{KEPT}{_stamp()}/"
    refs = (
        Ref(TIP, old, new),
        Ref(BASE, base, release.commit),
        Ref(f"{kept}{KEPT_TIP}", None, _before(overlay, old, release.commit, base)),
        Ref(f"{kept}{KEPT_BASE}", None, base),
    )
    # The name of the old one is written down first: after the switch only the memo knows it.
    remember(overlay.app_home, base, overlay.release(base, []))
    overlay.switch.go(Move("update", old, new, refs, BRANCH))
    remember(overlay.app_home, release.commit, release.name)


def _before(overlay: Overlay, tip: str, release: str, base: str) -> str:
    """The last state without this release. It is the tip, unless the person has joined the release
    by hand."""
    at = tip
    while overlay.comes_from(at, release):
        if at == release:
            return base
        at = quiet(overlay.checkout).commit(f"{at}^1")
    return at


def back(overlay: Overlay, onto: str | None = None) -> Json:
    """The state before the last update. What the person has done since stays below a name of its
    own, and the answer says which one."""
    with held(overlay.app_home, "back"):
        overlay.first()
        seen = overlay.ready(onto)
        base = overlay.base()
        kept = _kept(overlay.checkout)
        if not kept:
            raise Refused("ERR_NOT_FOUND_KEPT")
        name, state = kept[-1]
        tip, under = state[KEPT_TIP], state[KEPT_BASE]
        left = f"{LEFT}{_stamp()}"
        since = [one for one in overlay.own(seen) if not overlay.comes_from(tip, one.commit)]
        told: Json = {
            "onto": seen.commit,
            "to": tip,
            "base": under,
            "release": overlay.release(under, []),
            "from": None if base is None else overlay.release(base, overlay.own(seen)),
            "lost": [shown(one) for one in since if one.release is None],
            "left": left,
            "paths": overlay.between(seen.commit, tip),
            "notes": overlay.notes.all,
        }
        if onto is None:
            return told
        refs = (
            Ref(TIP, seen.commit, tip),
            Ref(BASE, base, under),
            Ref(left, None, seen.commit),
            Ref(f"{name}/{KEPT_TIP}", tip, None),
            Ref(f"{name}/{KEPT_BASE}", under, None),
        )
        overlay.switch.go(Move("back", seen.commit, tip, refs, BRANCH))
        remember(overlay.app_home, under, None)
        _forget(overlay.checkout, LEFT, most=MOST_KEPT)
        return {**told, "commit": tip}


def _kept(checkout: Path) -> list[tuple[str, dict[str, str]]]:
    """Every state that a way back can reach, the oldest first."""
    found: dict[str, dict[str, str]] = {}
    for name, commit in _refs(checkout, KEPT):
        state, _, part = name.rpartition("/")
        found.setdefault(state, {})[part] = commit
    whole = {KEPT_TIP, KEPT_BASE}
    return [(name, state) for name, state in sorted(found.items()) if set(state) == whole]


def _refs(checkout: Path, below: str) -> list[tuple[str, str]]:
    said = quiet(checkout).line("for-each-ref", "--format=%(refname) %(objectname)", below)
    lines = [line.split(" ") for line in said.splitlines()]
    return sorted((name, commit) for name, commit in lines)


def _forget(checkout: Path, below: str, *, most: int) -> None:
    """Of what stands below this name only the newest ones stay."""
    names = _refs(checkout, below)
    states = sorted({name.removeprefix(below).split("/")[0] for name, _ in names})
    old = set(states[: max(0, len(states) - most)])
    lines = [
        f"delete {name} {commit}\n"
        for name, commit in names
        if name.removeprefix(below).split("/")[0] in old
    ]
    if lines:
        # intentionally ignored: a name that is still there costs a little room, and the next
        # command tries it again
        with contextlib.suppress(CoreError):
            quiet(checkout, **IDENTITY).ask("update-ref", "--stdin", given="".join(lines).encode())


def _name(checkout: Path, name: str, commit: str) -> None:
    """Git cleans away what no name leads to."""
    quiet(checkout, **IDENTITY).ask("update-ref", "-m", "overlay update", name, commit)


def _count(checkout: Path, old: str, new: str) -> int:
    return int(quiet(checkout).line("rev-list", "--count", new, f"^{old}"))


def _stamp() -> str:
    """The names stand in the order of the time."""
    return f"{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}"
