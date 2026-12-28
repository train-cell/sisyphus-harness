"""Why the overlay does not do something, and what it has found on the way.

Each reason has a code of its own and the names that it is about, so that the terminal can say it in
the language of the person. The exit code follows from the beginning of the code (plan H12).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Final

from harness_protocol.brand_generated import COMMAND

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json

# `{0}` is the first name that it is about, `{all}` are all of them, and `{rest}` the ones that have
# no place of their own.
REFUSALS: Final[Mapping[str, str]] = {
    "ERR_BUSY": "{0} works at the overlay now",
    "ERR_BUSY_HOME": "another home of the harness changes the files of this checkout now",
    "ERR_HUMAN_DRIFT": "written meanwhile by somebody, so nothing else was changed: {all}",
    "ERR_HUMAN_DRIFT_OPEN": "not committed yet: {all}",
    "ERR_HUMAN_DRIFT_HALVES": "chosen for the next commit of git in another version than on the "
    "disk: {all}",
    "ERR_HUMAN_DRIFT_WAY": "nothing has changed. Something that git does not hold stands where new "
    "files would come: {all}. Move it to another place first",
    "ERR_HUMAN_DRIFT_INDEX": "nothing has changed: meanwhile somebody has chosen other files for "
    "the next commit of git",
    "ERR_STALE_SHOWN": "the checkout stands on another commit than the one that was shown",
    "ERR_STALE_BUNDLE": "what was measured belongs to another state of the program: {all}",
    "ERR_INVALID_BEGUN": "the overlay is there already: the branch {0}",
    "ERR_INVALID_BRANCH": "there is a branch {0}, and nobody has said from which release it comes. "
    f"Stand on it and name the commit: `{COMMAND} overlay begin --release COMMIT`",
    "ERR_NOT_FOUND_RELEASE": "this repository has no commit {0}",
    "ERR_INVALID_RELEASE": "this checkout does not come from {0}",
    "ERR_INVALID_SOURCE_ADDRESS": "an update comes out of a folder or a file of this computer. "
    "Fetch it with your own git first, and name that folder",
    "ERR_NOT_FOUND_SOURCE": "there is no {0}",
    "ERR_INVALID_SOURCE": "git cannot read {0}: {1}",
    "ERR_INVALID_SOURCE_SHORT": "{0} has only the newest part of the history, so nobody can say "
    "what came before this release. First, in that folder: `git fetch --unshallow`",
    "ERR_INVALID_SOURCE_NAME": "{0} has more than one state. Choose one with --release: {rest}",
    "ERR_INVALID_SOURCE_OWN": "{0} stands on your own overlay, and that is no release. Name the "
    "release with --release. There are: {rest}",
    "ERR_NOT_FOUND_IN_SOURCE": "{0} is not in {1}",
    "ERR_INVALID_SAME": "the overlay stands on {0} already",
    "ERR_INVALID_OLDER": "{0} is older than the release under the overlay. Back to an earlier "
    f"state: `{COMMAND} overlay back`",
    "ERR_INVALID_RELEASE_RULES": "the list of protected files of this release cannot be read: {0}",
    "ERR_STALE_RELEASE": "{0} is another state now than the one that was shown",
    "ERR_RECONCILE_UPDATE": "nothing has changed. You and the release have both changed these "
    "files: {all}",
    "ERR_RING0_OWN": "nothing has changed. Only a release changes these protected files, and yours "
    "are different: {all}",
    "ERR_UPDATE_RED": "nothing has changed. The new version did not pass `{0}`; everything that it "
    "said is in {1}: {rest}",
    "ERR_UPDATE_RED_TIME": "nothing has changed. `{0}` of the new version was ended after {2} "
    "minutes, which is as long as it may take; everything that it said is in {1}: {rest}",
    "ERR_UPDATE_RED_OUTPUT": "nothing has changed. `{0}` of the new version was ended because it "
    "said more than {2} MB; the beginning of that is in {1}: {rest}",
    "ERR_UPDATE_RED_DISK": "nothing has changed. `{0}` of the new version was ended because the "
    "disk is nearly full; everything that it said is in {1}: {rest}",
    "ERR_RECONCILE_LEFT": "nothing has changed. A program still uses {0}, the folder of an "
    "earlier update: end it, and then again. Its number: {rest}",
    "ERR_NOT_FOUND_KEPT": "no earlier state is kept",
    "ERR_INVALID_RELEASE_FILE": "the new state has a name or a kind of file that is refused: {all}",
    "ERR_INVALID_SPARSE": "git leaves out files of this checkout, and one that is not there cannot "
    "be exchanged: {all}. First: `git sparse-checkout disable`",
    "ERR_INVALID_CHECKOUT": "the kernel runs out of another folder: {0}",
    "ERR_NOT_FOUND_CHANGE": "no accepted change is called {0}",
    "ERR_NOT_FOUND_IN_OVERLAY": "{0} is not in the overlay",
    "ERR_NOT_FOUND_OWN": "the release has everything already that is in the overlay",
    "ERR_INVALID_EXPORT_MERGE": "“{0}” joins two lines of work. Name the changes in it, or export "
    "everything with --all",
    "ERR_INVALID_SIGN_NAME": (
        "say with which name it leaves: --name. Without < > @, and with at most 60 letters, or 30 "
        "Greek ones: git would write the address in its place"
    ),
    "ERR_INVALID_SIGN_MAIL": "say with which mail address it leaves: --mail",
    "ERR_INVALID_PLACE_THERE": "{0} is there already",
    "ERR_NOT_FOUND_PLACE": "there is no folder {0}",
    "ERR_INVALID_PLACE_INSIDE": "{0} lies in {1}. Say a folder outside of it",
    "ERR_INVALID_WORDS": "the list {0} cannot be used: {1}",
    "ERR_RECONCILE_EXPORT": "“{0}” needs another change of yours that is not among these. It is "
    "about {rest}. Name that one too, or export everything with --all",
    "ERR_RECONCILE_EXPORT_READ": "nothing was written. {0} does not say the same as the change "
    "that it was made from. Try it again",
    "ERR_PRIVATE_FOUND": "nothing was written. {0} things may not leave: {rest}",
    "ERR_INVALID_CHANGE": "{0} is in the overlay already",
    "ERR_APPROVAL_REQUIRED": "{0} has no yes of yours, it is {1}: "
    f"`{COMMAND} evolve approve {{0}}`",
    "ERR_RECONCILE_PATCH": "the patch of {0} does not give what was tried",
    "ERR_NOT_FOUND_OVERLAY": f"there is no overlay yet: `{COMMAND} overlay begin`",
    "ERR_INVALID_PLACE": "the checkout stands on {0}. First: `git switch overlay`",
    "ERR_IN_USE": "runs work with these files: {all}",
    "ERR_RECONCILE_BEGUN": "git has begun something here that nobody has ended: {all}",
    "ERR_RECONCILE_CONFLICT": "later changes are in the same lines of {all}",
    "ERR_RECONCILE_SWITCH": "{0} is in the checkout: a change of its files was stopped, and it "
    "belongs to another home of the harness. The command `overlay` with that home ends it",
    "ERR_RECONCILE_JOURNAL": "{0} says that a change of the files was stopped, and it is damaged "
    "or of another checkout. The old files are in git; the new ones in {1}. When `git status` says "
    "that the files are as you want them, delete both",
    "ERR_RECONCILE_FILE": "{0} could not be put back: {1}. The command `overlay` tries it again",
    "ERR_RECONCILE_INDEX": "the files are the old ones again, and the index of git is not: {0}. "
    "The command `overlay` tries it again",
    "ERR_OVERLAY_FILE": "nothing has changed. {0}: {1}",
    "ERR_GIT": "nothing has changed. {0}",
}
NOTES: Final[Mapping[str, str]] = {
    "finished": "`overlay {0}` had been stopped, and it was finished",
    "taken_back": "`overlay {0}` had been stopped, and it was taken back",
    "kept": "somebody had written these files meanwhile, and they are as that person left them: "
    "{all}",
    "base_found": "git had lost the name of the release: it is {0} again",
    "unreadable": "nobody can read what {0} is: {1}",
    "no_kernel": "the kernel does not answer, so nobody can say whether a run works with these "
    "files",
    "older_projects": "names of projects were taken from the {0} newest conversations. Write the "
    "name of an older project into {1}, and it is looked for too",
    "own_release": "no tag and no branch from elsewhere has the commit {0}, so it looks like one "
    "of yours. After this it counts as the release: what is in it is no change of yours, and "
    "whoever does not have it cannot use what you export. When you come from a real release, say "
    "which one: --release COMMIT",
    "no_release": "your overlay begins on the commit {0}, and no tag and no branch from elsewhere "
    "has it. So what stood there before your changes is looked at too, and the project can only "
    "use the folder when it has this commit. `overlay update` brings a real release under them",
    "not_written_down": "the kernel has not written down yet that {0} is in use: {1}",
    "still_running": "a program that a check of the release started is still running. Nothing "
    "proves that it is yours, so it was left alone. Its number: {all}",
}
# How many names a sentence has.
_SOME: Final = 10


class Refused(EvolveFailure):
    """`more` is what a program or a person needs to go on, and what does not fit in a sentence."""

    def __init__(self, code: str, *about: str, more: Json | None = None) -> None:
        super().__init__(code, _said(REFUSALS[code], about))
        self.about = about
        self.more = more or {}


@dataclass(slots=True)
class Notes:
    """What was found and put right on the way, for the person to read."""

    all: list[dict[str, object]] = field(default_factory=list)

    def add(self, code: str, *about: str) -> None:
        self.all.append({"code": code, "about": about, "text": _said(NOTES[code], about)})


def _said(sentence: str, about: tuple[str, ...]) -> str:
    own = sum(f"{{{at}}}" in sentence for at in range(len(about)))
    return sentence.format(*about, all=some(about), rest=some(about[own:]))


def some(names: Iterable[str]) -> str:
    found = list(names)
    more = f" and {len(found) - _SOME} more" if len(found) > _SOME else ""
    return f"{', '.join(found[:_SOME])}{more}"
