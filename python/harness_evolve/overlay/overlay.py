"""The local branch on which the changes of a person live (plan §10.8 "Where the PR goes", §16.2).

`overlay` begins at the commit of a release, and every commit after it is a change of the person:
their own work, or a change of the harness that they have said yes to. Nothing here runs by itself.
Each act is asked for twice: once to hear what would happen, and once with the commit that was shown
then (`onto`). When the checkout stands on another one meanwhile, nothing happens.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE, LINK, PROGRAM
from harness_protocol.brand_generated import COMMAND
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.core.bundle import ABOUT, CURRENT, PATCH, bundles, state_of
from harness_evolve.observe.record import Json
from harness_evolve.overlay.commits import Maker, Own, history, maker, message_of
from harness_evolve.overlay.journal import Move, Ref
from harness_evolve.overlay.kept import set_aside
from harness_evolve.overlay.memo import base_in, held, release_in, remember
from harness_evolve.overlay.names import BASE, BRANCH, IDENTITY, TIP
from harness_evolve.overlay.paths import is_safe
from harness_evolve.overlay.refusals import Notes, Refused
from harness_evolve.overlay.standing import Look, look, quiet
from harness_evolve.overlay.switch import Ended, Switch, says_nothing
from harness_evolve.propose.runs import SESSION as TRIALS
from harness_evolve.rollout.drift import SESSION as WATCH
from harness_evolve.rollout.way import NOT_YET

EDITS: Final = "Manual changes"
_MOST_RUNS: Final = 500
# In these sessions the engine keeps what its trials may spend. Such an account is open as long as
# its change is, and nobody works in it.
_ACCOUNTS: Final = frozenset({TRIALS, WATCH})
# What can come on the overlay, or what the record calls in use while the files do not have it, as
# after a way back. Everything else has been ended by the gate or by the person.
_WAITS: Final = frozenset({"awaiting_approval", "approved", "shadow", "canary", "promoted"})


@dataclass(slots=True)
class Overlay:
    checkout: Path
    app_home: Path
    # None: the kernel does not answer. Only the way back goes on without it.
    kernel: KernelClient | None
    tells: Callable[[str], None] = says_nothing
    notes: Notes = field(default_factory=Notes)

    def __post_init__(self) -> None:
        self.checkout = self.checkout.resolve()

    @property
    def system(self) -> KernelClient:
        assert self.kernel is not None
        return self.kernel

    @property
    def switch(self) -> Switch:
        return Switch(self.checkout, self.app_home / "state", self.tells)

    # ---------- how it stands ----------

    def stands(self) -> Json:
        """Everything that a person needs to know before they do something. A command that was
        stopped is ended first."""
        ended: Ended | None = None
        busy = None
        try:
            with held(self.app_home, "status"):
                ended = self.switch.recover()
        except Refused as problem:
            if problem.code != "ERR_BUSY":
                raise
            busy = problem.about[0]
        seen, base = look(self.checkout), self.base()
        own = [] if base is None else history(self.checkout, base, self.tip() or base)
        return {
            "is_on_it": seen.branch == BRANCH,
            "branch": seen.branch,
            "commit": seen.commit,
            "base": base,
            "release": None if base is None else self.release(base, own),
            "own": [shown(one) for one in own if one.release is None],
            "changed": seen.changed,
            "left_out": seen.left_out,
            "beside": seen.beside,
            "conflicts": seen.conflicts,
            "begun": seen.begun,
            "waits": self._waiting(own),
            "ended": ended and asdict(ended),
            "busy": busy,
            "notes": self.notes.all,
        }

    def base(self) -> str | None:
        """The commit of the release. When its name in git is gone the memo still has it, and it is
        believed when the branch really comes from there."""
        tip = self.tip()
        if tip is None:
            return None
        if (found := self._ref(BASE)) and self.comes_from(tip, found):
            return found
        if (kept := base_in(self.app_home)) and self.comes_from(tip, kept):
            words = ("update-ref", "-m", "overlay: found again", BASE, kept)
            quiet(self.checkout, **IDENTITY).ask(*words)
            self.notes.add("base_found", kept[:12])
            return kept
        return None

    def tip(self) -> str | None:
        return self._ref(TIP)

    def _ref(self, name: str) -> str | None:
        return quiet(self.checkout).line("for-each-ref", "--format=%(objectname)", name) or None

    def comes_from(self, tip: str, base: str) -> bool:
        try:
            quiet(self.checkout).ask("merge-base", "--is-ancestor", base, tip)
        except CoreError:
            return False
        return True

    def _named_so(self, base: str, own: Iterable[Own]) -> str | None:
        """How the person has called it when an update has brought it."""
        said = next((one.release for one in own if one.release and base in one.parents), None)
        return said or release_in(self.app_home, base)

    def is_public(self, base: str, own: Iterable[Own]) -> bool:
        """An overlay can begin on a commit of the person, and nobody else has that one. An update
        has brought it, or a tag or a branch from elsewhere has it: then others have it too."""
        if self._named_so(base, own):
            return True
        words = ("for-each-ref", "--count=1", "--contains", base, "refs/tags", "refs/remotes")
        return bool(quiet(self.checkout).line(*words))

    def release(self, base: str, own: Iterable[Own]) -> str:
        """The person's name for it, or a tag of this commit, or the commit itself."""
        if name := self._named_so(base, own):
            return name
        words = ("for-each-ref", "--points-at", base, "--format=%(refname:short)", "refs/tags")
        tags = quiet(self.checkout).line(*words).split("\n")
        return tags[0] or base[:12]

    def _waiting(self, own: Iterable[Own]) -> list[Json]:
        """Changes that the gate has accepted and that are not on the overlay."""
        inside = {one.change for one in own if not one.is_out}
        place = bundles(self.app_home)
        names = sorted(one.name for one in place.iterdir()) if place.is_dir() else []
        there = [name for name in names if (place / name / ABOUT).is_file() and name not in inside]
        told = [found for name in there if (found := self._about(name)) is not None]
        return [one for one in told if one["status"] in _WAITS]

    def _about(self, change: str) -> Json | None:
        try:
            story = self.system.call("promotion.rollout", {"candidate_id": change})
            about = json.loads((bundles(self.app_home) / change / ABOUT).read_text("utf-8"))
            return {"change": change, "status": story["status"], "title": str(about["change"])}
        except (KernelError, OSError, ValueError, KeyError) as problem:
            self.notes.add("unreadable", change, type(problem).__name__)
            return None

    # ---------- begin ----------

    def begin(
        self, release: str | None = None, *, with_edits: bool = False, onto: str | None = None
    ) -> Json:
        """`onto` None: only what would happen."""
        with held(self.app_home, "begin"):
            self.first()
            seen = look(self.checkout)
            self._is_the_kernels()
            self._is_as_shown(seen, onto)
            self._whole(seen)
            if self.base() is not None:
                raise Refused("ERR_INVALID_BEGUN", BRANCH)
            if self.tip() is not None and (release is None or seen.branch != BRANCH):
                raise Refused("ERR_INVALID_BRANCH", BRANCH)
            base = seen.commit if release is None else self._named(release)
            if not self.comes_from(seen.commit, base):
                raise Refused("ERR_INVALID_RELEASE", release or base)
            if seen.changed and not with_edits:
                raise Refused("ERR_HUMAN_DRIFT_OPEN", *seen.changed)
            if with_edits and seen.halves:
                raise Refused("ERR_HUMAN_DRIFT_HALVES", *seen.halves)
            edits = (*seen.changed, *seen.beside) if with_edits else ()
            own = history(self.checkout, base, seen.commit)
            if not self.is_public(base, []):
                self.notes.add("own_release", base[:12])
            told: Json = {
                "onto": seen.commit,
                "base": base,
                "release": self.release(base, []),
                "own": [shown(one) for one in own if one.release is None],
                "edits": edits,
                "beside": () if with_edits else seen.beside,
                "protected": self._protected({*edits, *self._touched(base, seen.commit)}),
                "notes": self.notes.all,
            }
            if onto is None:
                return told
            tip = self._with_edits(seen, edits) if edits else seen.commit
            # What is kept belongs to an overlay that is not there any more. A way back would go to
            # that one, so its names move to where the way back does not look.
            aside = set_aside(self.checkout) if self.tip() is None else ()
            refs = (Ref(TIP, self.tip(), tip), Ref(BASE, self._ref(BASE), base), *aside)
            self.switch.go(Move("begin", seen.commit, tip, refs, BRANCH))
            remember(self.app_home, base, None)
            return {**told, "commit": tip}

    def _named(self, release: str) -> str:
        try:
            return quiet(self.checkout).commit(release)
        except CoreError:
            raise Refused("ERR_NOT_FOUND_RELEASE", release) from None

    def _with_edits(self, seen: Look, edits: Iterable[str]) -> str:
        files: dict[str, tuple[str, bytes] | None] = {}
        for path in edits:
            if not is_safe(path):
                raise Refused("ERR_OVERLAY_FILE", path, "git cannot keep this name")
            files[path] = _on_disk(self.checkout / path, path)
        with maker(self.checkout) as make:
            tree = make.tree(seen.commit, files)
            text = "What the person had changed by hand before the overlay began."
            return make.commit(tree, [seen.commit], message_of(EDITS, [text]))

    # ---------- one change ----------

    def take(self, change: str, onto: str | None = None) -> Json:
        """Puts a change that the gate and the person have said yes to on the overlay, as one
        commit. The kernel sees by the files that it is in use."""
        with held(self.app_home, "take"):
            self.first()
            seen = self.ready(onto)
            if any(one.change == change and not one.is_out for one in self.own(seen)):
                raise Refused("ERR_INVALID_CHANGE", change)
            about = self._approved(change)
            told: Json = {
                "onto": seen.commit,
                "change": change,
                "title": about["change"],
                "why": about["weakness"],
                "paths": about["paths"],
                "notes": self.notes.all,
            }
            if onto is None:
                return told
            patch = (bundles(self.app_home) / change / PATCH).read_bytes()
            with maker(self.checkout) as make:
                tree = make.patched(seen.commit, patch)
                if tree != about["candidate_tree"]:
                    raise Refused("ERR_RECONCILE_PATCH", change)
                commit = make.commit(tree, [seen.commit], _message(about))
            self._goes("take", seen.commit, commit)
            return {**told, "commit": commit, **self._written_down(change)}

    def _approved(self, change: str) -> Json:
        """The bundle, when it is the one that was measured and the person has said yes."""
        # A name with a way in it would read a file of another folder.
        is_name = change == Path(change).name
        if not is_name or not (bundles(self.app_home) / change / ABOUT).is_file():
            raise Refused("ERR_NOT_FOUND_CHANGE", change)
        found = state_of(self.system, self.app_home, change, checkout=self.checkout)
        if found["state"] != CURRENT:
            raise Refused("ERR_STALE_BUNDLE", *found["why"])
        status = self.system.call("promotion.rollout", {"candidate_id": change})["status"]
        if status != "approved":
            raise Refused("ERR_APPROVAL_REQUIRED", change, status)
        text = (bundles(self.app_home) / change / ABOUT).read_text(encoding="utf-8")
        about: Json = json.loads(text)
        return about

    def _written_down(self, change: str) -> Json:
        """The step of `rollout` for this one change. The code is in use without it too."""
        wish: Json = {"candidate_id": change, "pilot_project_id": NOT_YET}
        try:
            return {"status": self.system.call("promotion.start_shadow", wish)["status"]}
        except KernelError as problem:
            self.notes.add("not_written_down", change, str(problem))
            return {"status": "approved"}

    def drop(self, change: str, onto: str | None = None) -> Json:
        """Takes one change out again, with a commit of its own. What came later stays."""
        with held(self.app_home, "drop"):
            self.first()
            seen = self.ready(onto)
            found = next(
                (one for one in self.own(seen) if one.change == change and not one.is_out), None
            )
            if found is None:
                raise Refused("ERR_NOT_FOUND_IN_OVERLAY", change)
            with maker(self.checkout) as make:
                tree = make.without(seen.commit, found.commit)
                told: Json = {
                    "onto": seen.commit,
                    "change": change,
                    "title": found.title,
                    "takes_back": found.commit,
                    "paths": self.between(seen.commit, tree),
                    "notes": self.notes.all,
                }
                if onto is None:
                    return told
                commit = _taken_back(make, tree, seen.commit, found)
            self._goes("drop", seen.commit, commit)
            return {**told, "commit": commit}

    # ---------- what every act looks at first ----------

    def first(self) -> None:
        if ended := self.switch.recover():
            self.notes.add(ended.how, ended.kind)
            if ended.kept:
                self.notes.add("kept", *ended.kept)

    def _is_as_shown(self, seen: Look, onto: str | None) -> None:
        if onto is not None and onto != seen.commit:
            raise Refused("ERR_STALE_SHOWN")

    def _whole(self, seen: Look) -> None:
        if seen.begun or seen.conflicts:
            raise Refused("ERR_RECONCILE_BEGUN", *filter(None, (seen.begun, *seen.conflicts)))
        if seen.left_out:
            raise Refused("ERR_INVALID_SPARSE", *seen.left_out)

    def ready(self, onto: str | None, *, without_kernel: bool = False) -> Look:
        """On the overlay, with nothing that is not committed, and nobody works with the files.
        `without_kernel`: when it does not answer, that is said and stops nothing."""
        seen = look(self.checkout)
        self._is_as_shown(seen, onto)
        self._whole(seen)
        if self.base() is None:
            raise Refused("ERR_NOT_FOUND_OVERLAY")
        if seen.branch != BRANCH:
            raise Refused("ERR_INVALID_PLACE", seen.branch or seen.commit[:12])
        if seen.changed:
            raise Refused("ERR_HUMAN_DRIFT_OPEN", *seen.changed)
        try:
            if self.kernel is not None:
                self._is_the_kernels()
            works = [] if self.kernel is None else self._at_work()
        except (KernelError, OSError):
            if not without_kernel:
                raise
            self.kernel = None
            works = []
        if self.kernel is None:
            self.notes.add("no_kernel")
        if works:
            raise Refused("ERR_IN_USE", *works)
        return seen

    def _is_the_kernels(self) -> None:
        """The kernel measures and guards the checkout out of which it runs, and no other one."""
        asked: Json = {"path": str(self.checkout / "policy/ring0.toml")}
        its = self.system.call("trust.check_ring0_path", asked)["checkout"]
        if its is None or Path(its).resolve() != self.checkout:
            raise Refused("ERR_INVALID_CHECKOUT", str(its))

    def _at_work(self) -> list[str]:
        page = self.system.call("run.list", {"open": True, "limit": _MOST_RUNS})
        return [one["run_id"] for one in page["runs"] if one["session_id"] not in _ACCOUNTS]

    def own(self, seen: Look) -> list[Own]:
        base = self.base()
        assert base is not None
        return history(self.checkout, base, seen.commit)

    def _goes(self, kind: str, old: str, new: str) -> None:
        self.switch.go(Move(kind, old, new, (Ref(TIP, old, new),), BRANCH))

    def _touched(self, old: str, new: str) -> list[str]:
        return [] if old == new else self.between(old, new)

    def between(self, old: str, new: str) -> list[str]:
        words = ("diff-tree", "-r", "-z", "--name-only", "--no-renames", old, new)
        return [os.fsdecode(one) for one in quiet(self.checkout).ask(*words).split(b"\0")[:-1]]

    def _protected(self, paths: Iterable[str]) -> list[str]:
        """Files that an update takes from the release, whatever stands here."""
        found = []
        for path in sorted(paths):
            asked: Json = {"path": str(self.checkout / path)}
            if self.system.call("trust.check_ring0_path", asked)["is_ring0"]:
                found.append(path)
        return found


def _taken_back(make: Maker, tree: str, tip: str, found: Own) -> str:
    text = f"It takes back {found.commit}. Later changes stay."
    said = {"takes_back": found.commit}
    return make.commit(tree, [tip], message_of(f"Take back: {found.title}", [text], **said))


def _message(about: Json) -> str:
    change = about["candidate_id"]
    text = [
        str(about["weakness"]),
        "The gate has accepted it and the person has said yes to it. The tasks that every change "
        f"is measured with: evals/frozen/FROZEN.sha256 {about['frozen_sha256']}.",
        f"To take it back: `{COMMAND} overlay drop {change}`",
    ]
    said = {"change": change, "version": about["candidate_sha256"]}
    return message_of(str(about["change"]), text, **said)


def _on_disk(place: Path, path: str) -> tuple[str, bytes] | None:
    """As git would hold it."""
    try:
        if place.is_symlink():
            return LINK, os.fsencode(place.readlink())
        if place.is_file():
            is_program = bool(place.stat().st_mode & 0o100)
            return PROGRAM if is_program else FILE, place.read_bytes()
        if not os.path.lexists(place):
            return None
    except OSError as problem:
        raise Refused("ERR_OVERLAY_FILE", path, problem.strerror or "") from None
    raise Refused("ERR_OVERLAY_FILE", path, "git cannot keep this kind of file")


def shown(one: Own) -> Json:
    return {
        "commit": one.commit,
        "title": one.title,
        "change": one.change,
        "seconds": one.seconds,
        "is_out": one.is_out,
        "takes_back": one.takes_back,
    }
