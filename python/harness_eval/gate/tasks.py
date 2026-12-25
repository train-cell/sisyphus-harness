"""Where the tasks of a trial lie (plan §11.2, §11.4). The gate reads them there itself: which of
them are protected, which belong together and how much each may use is no word of the one who asks.

The open suites belong to the installation. The examples of a weakness lie in the folder of the
trial, and the batches that nobody has seen beside the trials, in the home of the kernel.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Final

from harness_protocol.canonical import canonical_sha256

from harness_eval.arena.task import Suite, Task
from harness_eval.gate.errors import GateError
from harness_eval.gate.trial import PRIVATE, REGRESSION, REPAIR, SEALED, UNREADABLE, WRONG, Trial

ROOT: Final = Path(__file__).resolve().parents[3]
OPEN_SUITES: Final = (ROOT / "evals" / "dev", ROOT / "evals" / "frozen")
# In the folder of a trial: the names of its two batches, and its examples of the weakness.
BATCHES: Final = "batches.json"
EXAMPLES: Final = "examples"
PRIVATE_NAME: Final = re.compile(r"private-([1-9][0-9]*)")


def sealed_name(candidate_id: str) -> str:
    """A sealed batch belongs to one candidate."""
    return f"{SEALED}-{candidate_id}"


def drift_name(state_id: str, live_sha256: str) -> str:
    """The unseen tasks of the comparison of two states belong to these two."""
    pair = f"{state_id}\n{live_sha256}"
    return f"drift-{hashlib.sha256(pair.encode()).hexdigest()[:24]}"


def batch_in(app_home: Path, split: str, name: str) -> Path:
    return app_home / "evals" / "batches" / name / "evals" / split


def one_as_two(suites: Iterable[Suite], before: Iterable[Suite] = ()) -> tuple[str, str] | None:
    """Two tasks that ask the same thing about the same project and are said to be of two families.
    Whatever is proven counts families, so a task under two names would count twice. The second one
    is a task of these suites, and the first one can also be in those from before."""
    seen = {_asked(task): task for suite in before for task in suite.tasks}
    for suite in suites:
        for task in suite.tasks:
            first = seen.setdefault(_asked(task), task)
            if first.spec.family != task.spec.family:
                return first.spec.id, task.spec.id
    return None


def _asked(task: Task) -> str:
    """Everything that an arm gets of a task."""
    files = {
        path.relative_to(task.repo_dir).as_posix(): path.read_bytes().hex()
        for path in task.repo_dir.rglob("*")
        if path.is_file()
    }
    return canonical_sha256({"prompt": task.spec.prompt, "files": files})


def places_of(
    folder: Path, trial: Trial, open_suites: tuple[Path, ...] = OPEN_SUITES
) -> Mapping[str, tuple[Path, ...]]:
    """The suites of each stage of a trial in `<home>/evals/trials/<its name>`."""
    app_home = folder.parents[2]
    try:
        names = json.loads((folder / BATCHES).read_text(encoding="utf-8"))
        private, sealed = names[PRIVATE], names[SEALED]
        is_known = PRIVATE_NAME.fullmatch(private) and sealed == sealed_name(trial.candidate_id)
    except (OSError, *UNREADABLE) as error:
        raise GateError(WRONG, "the names of the batches cannot be read") from error
    if not is_known:
        raise GateError(WRONG, "a trial has a batch of all and a sealed one of its own")
    return {
        REGRESSION: open_suites,
        REPAIR: (folder / EXAMPLES,),
        PRIVATE: (batch_in(app_home, PRIVATE, private),),
        SEALED: (batch_in(app_home, SEALED, sealed),),
    }


def places_of_states(
    folder: Path,
    state_id: str,
    live: Mapping[str, str],
    open_suites: tuple[Path, ...] = OPEN_SUITES,
) -> Mapping[str, tuple[Path, ...]]:
    """The same for the comparison of two states, which has all of its tasks in one stage. Without
    unseen ones there are too few families for a yes, and the open ones can still show a loss."""
    name = drift_name(state_id, canonical_sha256(dict(live)))
    unseen = batch_in(folder.parents[2], PRIVATE, name)
    return {REGRESSION: (*open_suites, *((unseen,) if unseen.is_dir() else ()))}
