"""What a run was made of, as numbers: all that was written down before the first run, and the state
of the program that played it."""

from __future__ import annotations

import hashlib
import subprocess
from collections.abc import Iterator
from pathlib import Path
from typing import Final

from harness_eval.arena.installation import IGNORED
from harness_protocol.canonical import canonical_sha256

from harness_experiments.kernel import ROOT, kernel_binary
from harness_experiments.pilot import follow, news, skills
from harness_experiments.pilot.stories import E6, Stories

# How a played model behaves: its code, and its window with the made-up prices. Whoever changes one
# of them has another model, and the stored results say nothing about that one.
PLAYED: Final = (
    *("arm.py", "arm.ts", "critic.ts", "played.ts", "session.ts", "turn.ts"),
    "../models.json",
)
# Everything that a run reads in this checkout. The program of the kernel stands beside it.
PROGRAM: Final = (
    "python/harness_*",
    "packages/*/src",
    "packages/cli/test/support",
    "evals/contracts",
    "evals/dev",
    "evals/frozen",
    "evals/generator",
    "evals/experiments/e6",
    "evals/experiments/g1",
    "evals/experiments/lib",
    "evals/experiments/models.json",
    "policy",
    "defaults",
    # What a grown pack begins with, what `grow` looks through first, and the pack and the solver of
    # G1, which are the ones of the growth tests.
    "templates/organs",
    "docs/guides",
    "python/tests/harness_evolve/grow/grow_support.py",
    "python/tests/harness_evolve/prove/played_arm.py",
    "brand.toml",
)


def settings_sha256(stories: Stories, played: Path = E6) -> str:
    """The requests, the cases and the stories, with the ends that they have to have, and the played
    models."""
    files = (skills.FILE, news.FILE, *follow.FILES, *(played / name for name in PLAYED))
    return canonical_sha256([stories.sha256, *map(_sha256, files)])


def program_sha256(root: Path = ROOT) -> str:
    """The state of the program. Half a run with one and half with another one is no run at all."""
    files = {
        path.relative_to(root).as_posix(): _sha256(path)
        for part in PROGRAM
        for place in root.glob(part)
        for path in _files(place)
    }
    return canonical_sha256([files, _sha256(kernel_binary(("debug",)))])


def commit() -> str | None:
    """The commit of this checkout, with a `+` when a file of it was changed since. For whoever
    reads the page: the digest above says nothing to a person."""
    head = _git("rev-parse", "HEAD")
    if head is None:
        return None
    return f"{head}+" if _git("status", "--porcelain", "--untracked-files=no") else head


def _files(place: Path) -> Iterator[Path]:
    found = [place] if place.is_file() else place.rglob("*")
    for path in found:
        if path.is_file() and not IGNORED & set(path.parts):
            yield path


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _git(*words: str) -> str | None:
    done = subprocess.run(["git", *words], cwd=ROOT, capture_output=True, text=True, check=False)
    return done.stdout.strip() if done.returncode == 0 else None
