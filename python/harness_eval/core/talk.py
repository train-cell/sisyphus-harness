"""How the judge hears what the programs of a run have said (`behind/keeper.py`).

There is one program that the judge itself has started, and two pipes between the two. No file and
no other program is on the way. So whoever rewrites every file of the folder changes nothing here,
and whoever ends that first program ends the run without a result.
"""

from __future__ import annotations

import json
import os
import threading
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO, Any, Final

from harness_eval.arena.processes import Identity
from harness_eval.core.errors import CoreError
from harness_eval.core.left import Marks, Member, named

# So many test programs at once. The computer has more to do.
AT_ONCE: Final = 4
# One program that takes longer hangs.
PROGRAM_S: Final = 1200.0
MOST_WRITTEN: Final = 8 << 20
CLOSES_S: Final = 30.0
# A program that is being ended may start another one.
MOST_ENDS: Final = 40
_KEEPER: Final = Path(__file__).with_name("behind") / "keeper.py"


@dataclass(frozen=True, slots=True)
class Program:
    """One command of a run. With `reports` it gets a pipe of its own to the judge, whose number
    stands in `HARNESS_TOLD`. One that says nothing for `quiet_s` hangs, and it is stopped."""

    words: Sequence[str]
    env: Mapping[str, str] = field(default_factory=dict)
    reports: bool = False
    limit_s: float = PROGRAM_S
    quiet_s: float | None = None
    where: Path | None = None
    most: int = MOST_WRITTEN


@dataclass(frozen=True, slots=True)
class Heard:
    """What came out of one program. `told` is its report, and `problem` says why it was stopped or
    why nobody can use what it said."""

    code: int | None
    out: str = ""
    err: str = ""
    told: str = ""
    problem: str = ""

    @property
    def why(self) -> str:
        """For a person who wants to know why there is no report."""
        return self.problem or (self.err or self.out).strip()[-300:] or "it said nothing"


def keeper(python: Path) -> list[str]:
    """The command of the first program. Nothing below the code of a change is loaded for it."""
    text = _KEEPER.read_text(encoding="utf-8")
    return [str(python), "-I", "-S", "-B", "-c", text]


class Talk:
    """One run, from the side of the judge."""

    def __init__(
        self, programs: Sequence[Program], tree: Path, limit_s: float, marks: Marks | None
    ) -> None:
        self._count = len(programs)
        self._task = {
            "limit_s": limit_s,
            "at_once": AT_ONCE,
            "programs": [
                {
                    "words": list(one.words),
                    "env": dict(one.env),
                    "where": str(one.where or tree),
                    "reports": one.reports,
                    "limit_s": one.limit_s,
                    "quiet_s": one.quiet_s,
                    "most": one.most,
                }
                for one in programs
            ],
        }
        self._marks = marks
        self._heard: dict[int, Heard] = {}
        # The keeper has said so, and after that nothing of the run is there any more.
        self._all_heard = self._has_ended = False
        self._wrong: CoreError | None = None
        self.left: list[Member] = []
        asked, questions = os.pipe()
        answers, told = os.pipe()
        self.given = (asked, told)
        self._questions, self._answers = os.fdopen(questions, "wb"), os.fdopen(answers, "rb")
        self._thread = threading.Thread(target=self._listen, daemon=True)
        self._pid = 0

    @property
    def numbers(self) -> list[str]:
        """The words with which the keeper finds its ends of the pipes."""
        return [str(number) for number in self.given]

    def begin(self, identity: Identity) -> None:
        """The keeper has its ends now, so nobody else needs them."""
        self._pid = identity.group
        self._close_given()
        self._thread.start()

    def _close_given(self) -> None:
        for number in self.given:
            os.close(number)
        self.given = (-1, -1)

    def close(self) -> None:
        """After the end of the run, also of one that was broken off or that has lost its first
        program. Then the judge ends the others itself, and who is still there is named."""
        _whatever_comes(self._end_all)

    def _end_all(self) -> None:
        if self._thread.ident is None:
            if self.given[0] >= 0:
                self._close_given()
        else:
            self._thread.join(CLOSES_S)
            if self._marks is not None and not self._has_ended:
                self.left = self._marks.end()
        if not self._thread.is_alive():
            for pipe in (self._questions, self._answers):
                _close(pipe)

    def heard(self, code: int | None, problem: str) -> list[Heard]:
        """What each program has said, in their order. A run that did not end as it should has said
        nothing."""
        if self.left:
            who = named(self.left)
            raise CoreError("ERR_LEFT", f"programs of a test could not be ended: {who}")
        if self._wrong is not None:
            raise self._wrong
        if problem or code != 0 or not self._has_ended or len(self._heard) != self._count:
            why = problem or "its first program was ended by another one"
            raise CoreError("ERR_RUN", f"nobody knows what the run has said: {why}")
        return [self._heard[number] for number in range(self._count)]

    # ---- in a thread of its own, while the caller watches the keeper ----

    def _listen(self) -> None:
        try:
            self._say(self._task)
            while not self._all_heard:
                self._hear(self._next())
                if self._marks is not None:
                    self._ask_to_end(self._marks.look(self._pid) or ())
            self._end_left()
            self._has_ended = True
        except CoreError as error:
            self._wrong = error
        except (OSError, EOFError, ValueError, TypeError, KeyError):
            # intentionally ignored: the keeper is gone, and `heard` says that the run has no result
            return
        finally:
            # Now the keeper ends too.
            _close(self._questions)

    def _next(self) -> dict[str, Any]:
        line = self._answers.readline()
        if not line:
            raise EOFError
        said: dict[str, Any] = json.loads(line)
        return said

    def _hear(self, said: dict[str, Any]) -> None:
        if "ended" in said:
            self._all_heard = True
            return
        number = said.pop("number")
        if number in self._heard:
            raise CoreError("ERR_RUN", "a program of a run was heard twice")
        self._heard[number] = Heard(**said)

    def _say(self, what: Mapping[str, Any]) -> None:
        self._questions.write(json.dumps(what).encode() + b"\n")
        self._questions.flush()

    def _ask_to_end(self, found: Collection[Member]) -> bool:
        """Two looks one after the other have to name the same program, and then the keeper sends
        the signal, which reaches only programs of this very start. While tests work, it leaves
        everybody alone whom one of them could have started."""
        if self._marks is None or not found:
            return True
        same = set(found) & set(self._marks.look(self._pid) or ())
        self._say({"end": [[one.pid, one.began_ns] for one in same], "judge": os.getpid()})
        while "tried" not in (said := self._next()):
            self._hear(said)
        return bool(said["tried"])

    def _end_left(self) -> None:
        """Ends what is still there after the last program."""
        if self._marks is None:
            # Behind `bwrap` everything ends with the first program.
            return
        for _ in range(MOST_ENDS):
            found = self._marks.left(self._pid)
            if not found or not self._ask_to_end(found):
                break
        self.left = self._marks.end(self._pid)


def _whatever_comes(does: Callable[[], None]) -> None:
    """Nobody comes after the judge who would end what it leaves. So when it is told to end in the
    middle of this, it does it first. It listens to that word only once (`__main__.py`)."""
    try:
        does()
    except KeyboardInterrupt:
        does()
        raise


def _close(pipe: IO[bytes]) -> None:
    try:
        pipe.close()
    except OSError:
        # intentionally ignored: what was not written yet has nobody who reads it
        return


__all__ = ["AT_ONCE", "Heard", "Program", "Talk", "keeper"]
