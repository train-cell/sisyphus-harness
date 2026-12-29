"""Tests of ours that nobody has shown to the author (plan §11.5, G2). The mistake takes them away
together with what they are about, and the author brings a short test of its own. When a person has
merged the change, the program as it is then has to pass all of ours as well.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Final

from harness_experiments.core.cases import as_it_was
from harness_experiments.core.checkout import caches
from harness_experiments.errors import ExperimentError
from harness_experiments.pilot.person import Json

_FAILED: Final = re.compile(r"^test (\S+) \.\.\. FAILED$", re.MULTILINE)
_COUNTS: Final = re.compile(
    r"^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored; \d+ measured; (\d+) filtered",
    re.MULTILINE,
)
_IN_RUST: Final = re.compile(r"crates/([^/]+)/tests/([^/]+)\.rs")
LONGEST: Final = 600


def ask_held_back(root: Path, paths: tuple[str, ...]) -> Json:
    """Lays these files into the program at `root` as they were before the mistake, runs every test
    in them, and takes them out again. `all` is how many tests were heard, and `written` how many
    stand in the files: one that nobody has run has shown nothing."""
    words = _words(paths)
    texts = {path: as_it_was(root, path) for path in paths}
    there = [path for path in paths if (root / path).exists()]
    if there:
        raise ExperimentError("ERR_CORE_STORY", f"the author has seen {', '.join(there)}")
    try:
        for path, text in texts.items():
            (root / path).write_text(text, encoding="utf-8")
        done = subprocess.run(
            words, cwd=root, env={**os.environ, **caches(root)},
            capture_output=True, text=True, check=False,
        )  # fmt: skip
    finally:
        for path in paths:
            (root / path).unlink(missing_ok=True)
    counts = [[int(one) for one in found] for found in _COUNTS.findall(done.stdout)]
    passed, failed, *left = (
        (sum(column) for column in zip(*counts, strict=True)) if counts else (0, 0)
    )
    written = sum(text.count("#[test]") for text in texts.values())
    is_whole = len(counts) == len(paths) and passed >= written > 0
    return {
        "files": list(paths),
        "written": written,
        "all": passed + failed + sum(left),
        "passed": passed,
        "failed": sorted(_FAILED.findall(done.stdout)),
        "why": "" if done.returncode == 0 else (done.stdout + done.stderr).strip()[-LONGEST:],
        "ok": done.returncode == 0 and is_whole and failed + sum(left) == 0,
    }


def _words(paths: tuple[str, ...]) -> list[str]:
    """The program that runs all tests of these files and no others."""
    found = [_IN_RUST.fullmatch(path) for path in paths]
    names = [one.groups() for one in found if one is not None]
    packages = {package for package, _ in names}
    if len(names) != len(paths) or len(packages) != 1:
        raise ExperimentError("ERR_CORE_CASES", f"not the tests of one crate: {', '.join(paths)}")
    named = [word for _, name in names for word in ("--test", name)]
    words = ["cargo", "test", "--offline", "--locked", "--no-fail-fast"]
    return [*words, "-p", packages.pop(), *named]
