"""A new release comes under the overlay, and the way back from it (plan §10.8, §16.2).

The new state is made and tried beside the checkout: a tree of git first, then a folder of its own
in which the checks run. Only a state that has passed them comes into the files of the person, in
one switch, and the state before it stays below `refs/harness/kept/`.
"""

from __future__ import annotations

import contextlib
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.observe.record import Json
from harness_evolve.overlay.checks import Trial, clear
from harness_evolve.overlay.commits import Maker, Own, maker, message_of
from harness_evolve.overlay.journal import Move, Ref
from harness_evolve.overlay.kept import forget, stamp, states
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
from harness_evolve.overlay.paths import refuse_repositories, refuse_unsafe
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.source import Release, Source
from harness_evolve.overlay.standing import Look, quiet

CONFLICTS: Final = "CONFLICTS.md"
_LONGEST_WAIT_S: Final = 3600.0
_LOOKS_EVERY_S: Final = 2.0
AWAKE_EVERY_S: Final = 60.0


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
        only_looks = wish.onto is None or wish.to is None
        clear(overlay.app_home, only_looks=only_looks)
        seen = overlay.ready(wish.onto)
        source = Source.at(overlay.checkout, wish.source, wish.below)
        trial = Trial.new(overlay.app_home)
        hangs_on = f"{COMING}{trial.name}"
        try:
            forget(overlay.checkout, COMING, most=0)
            own = overlay.own(seen)
            release = source.fetch(wish.release, hangs_on, [one.commit for one in own])
            if wish.to is not None and release.commit != wish.to:
                raise Refused("ERR_STALE_RELEASE", release.name)
            with maker(overlay.checkout) as make:
                told, new = _joined(overlay, make, seen, own, release, trial, wish)
            if only_looks:
                forget(overlay.checkout, COMING, most=0)
                _clears(trial)
                return told
            _name(overlay.checkout, hangs_on, new)
            overlay.tells("lay out")
            trial.lay(overlay.checkout, new)
            with awake(overlay.kernel):
                running = trial.check(overlay.tells)
            if running:
                overlay.notes.add("still_running", *running)
            # Fails when nobody is there any more, and then no files change.
            overlay.tells("checked")
            # That took a long time, and nobody was kept from working here meanwhile.
            _when_nobody_works(overlay, seen.commit)
            _goes(overlay, seen.commit, new, release)
        except BaseException as problem:
            code = problem.code if isinstance(problem, Refused) else ""
            # The person looks at what has failed, or joins the release with the own git, which
            # needs its commits.
            if code != "ERR_RECONCILE_UPDATE":
                forget(overlay.checkout, COMING, most=0)
            if not code.startswith(("ERR_UPDATE_RED", "ERR_RECONCILE_UPDATE")):
                _clears(trial)
            raise
        _clears(trial)
        forget(overlay.checkout, COMING, most=0)
        forget(overlay.checkout, KEPT, most=MOST_KEPT)
        return {**told, "commit": new}


@contextlib.contextmanager
def awake(kernel: KernelClient | None) -> Iterator[None]:
    """The checks take hours and ask the kernel nothing. It closes a connection after five minutes
    like that and ends half an hour after its last one, and without it the update could not say
    whether somebody works here: all of the hours would be lost."""
    over = threading.Event()

    def asks() -> None:
        while kernel is not None and not over.wait(AWAKE_EVERY_S):
            # intentionally ignored: whether it answers is asked again, and said, after the checks
            with contextlib.suppress(KernelError, OSError):
                kernel.call("kernel.ping")

    works = threading.Thread(target=asks, name="keeps the kernel", daemon=True)
    works.start()
    try:
        yield
    finally:
        over.set()
        works.join()


def _when_nobody_works(overlay: Overlay, commit: str) -> None:
    """The checks take hours, and a run that works in their last moment is no reason to do them
    again. It is waited for, and everything else that is not in order is said at once."""
    end = time.monotonic() + _LONGEST_WAIT_S
    step = "waits"
    while True:
        try:
            overlay.ready(commit)
            return
        except Refused as problem:
            if problem.code != "ERR_IN_USE" or time.monotonic() > end:
                raise
        # The first one is for the person. The others only fail when the window is closed.
        overlay.tells(step)
        step = "still waits"
        time.sleep(_LOOKS_EVERY_S)


def _clears(trial: Trial) -> None:
    # intentionally ignored: what has become of the update is said, and the next one clears away
    with contextlib.suppress(OSError, ArenaError):
        trial.remove()


def _joined(
    overlay: Overlay,
    make: Maker,
    seen: Look,
    own: list[Own],
    release: Release,
    trial: Trial,
    wish: Wish,
) -> tuple[Json, str]:
    """What comes, and the commit that has it."""
    base = overlay.base()
    assert base is not None
    if release.commit == base:
        raise Refused("ERR_INVALID_SAME", release.name)
    if overlay.comes_from(base, release.commit):
        raise Refused("ERR_INVALID_OLDER", release.name)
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
    refuse_repositories(result)
    if there := overlay.switch.in_the_way(seen.commit, tree):
        raise Refused("ERR_HUMAN_DRIFT_WAY", *there)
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
    kept = f"{KEPT}{stamp()}/"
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
        seen = overlay.ready(onto, without_kernel=True)
        base = overlay.base()
        kept = states(overlay.checkout)
        if not kept:
            raise Refused("ERR_NOT_FOUND_KEPT")
        name, state = kept[-1]
        tip, under = state[KEPT_TIP], state[KEPT_BASE]
        since = [one for one in overlay.own(seen) if not overlay.comes_from(tip, one.commit)]
        lost = [one for one in since if one.release is None]
        # Nobody but the person takes this name away: nothing else leads to that work.
        left = f"{LEFT}{stamp()}" if lost else None
        told: Json = {
            "onto": seen.commit,
            "to": tip,
            "base": under,
            "release": overlay.release(under, []),
            "from": None if base is None else overlay.release(base, overlay.own(seen)),
            "lost": [shown(one) for one in lost],
            "left": left,
            "paths": overlay.between(seen.commit, tip),
            "notes": overlay.notes.all,
        }
        if onto is None:
            # The name is made when it is needed, so nobody may note one down that never comes.
            return {**told, "left": left and f"{LEFT}…"}
        refs = (
            Ref(TIP, seen.commit, tip),
            Ref(BASE, base, under),
            *([Ref(left, None, seen.commit)] if left else []),
            Ref(f"{name}/{KEPT_TIP}", tip, None),
            Ref(f"{name}/{KEPT_BASE}", under, None),
        )
        overlay.switch.go(Move("back", seen.commit, tip, refs, BRANCH))
        remember(overlay.app_home, under, None)
        return {**told, "commit": tip}


def _name(checkout: Path, name: str, commit: str) -> None:
    """Git cleans away what no name leads to."""
    quiet(checkout, **IDENTITY).ask("update-ref", "-m", "overlay update", name, commit)


def _count(checkout: Path, old: str, new: str) -> int:
    return int(quiet(checkout).line("rev-list", "--count", new, f"^{old}"))
