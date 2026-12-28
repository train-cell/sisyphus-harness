"""One thing for several test programs: the first one makes it, the others wait and use it.

The check starts a pytest of its own for each file, a few at once (`step_test_python`). A release
takes half a minute to pack, and ten files need the same one."""

from __future__ import annotations

import fcntl
import json
import os
import shutil
from collections.abc import Callable
from pathlib import Path

BY_THE_CHECK = "HARNESS_PYTEST_RESULTS"


def is_the_check() -> bool:
    """The check has built the programs and looks at its end whether they are still the same ones
    (`replaced` in scripts/harness_dev/steps.py), while other tests start them. So nobody builds
    them once more then."""
    return BY_THE_CHECK in os.environ


def folder_of_the_check() -> Path | None:
    """The folder in which the test programs of one run of the check leave their results. The check
    makes it anew each time, so what lies there comes out of the sources of now. A second look at
    one file has no such folder, and neither has a person who starts pytest."""
    results = os.environ.get(BY_THE_CHECK)
    folder = Path(results).parent if results else None
    return folder if folder is not None and folder.name == "pytest" else None


def made_once(folder: Path, make: Callable[[Path], dict[str, Path]]) -> dict[str, Path]:
    """What `make` has written into `folder`, by its names. Whoever comes second waits for the first
    one. When that one was killed, what it has left goes, and the next one begins anew."""
    folder.parent.mkdir(parents=True, exist_ok=True)
    done = folder.with_name(folder.name + ".json")
    with folder.with_name(folder.name + ".lock").open("ab") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not done.is_file():
            shutil.rmtree(folder, ignore_errors=True)
            folder.mkdir()
            names = {name: str(path) for name, path in make(folder).items()}
            partial = done.with_name(done.name + ".partial")
            partial.write_text(json.dumps(names), encoding="utf-8")
            partial.replace(done)
    found = json.loads(done.read_text(encoding="utf-8"))
    return {name: Path(path) for name, path in found.items()}
