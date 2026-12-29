"""A copy of this program as an installation of its own, with a mistake in it.

The base of a change of the program is the checkout of the kernel (D57). So the kernel, the engine
and the command line all run out of this copy, and what a person merges is merged there. The
libraries are those of this checkout, as links, and the programs that Rust has built are copies.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Final

from harness_eval.core.objects import Git
from harness_eval.core.room import NAMED, give_packages, give_programs, tools_of
from harness_eval.core.tree import lay
from harness_evolve.core.workplace import programs_of

from harness_experiments.core.cases import Case, edited
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

TARGET: Final = ".cache/target"
BUILT: Final = f"{TARGET}/debug"
# What stands in it and belongs to no commit.
BESIDE: Final = (".venv", ".cache", "node_modules")


def make_checkout(place: Path, case: Case) -> str:
    """Lays it out and answers with the commit in which the mistake stands."""
    of_ours = Git(ROOT)
    lay(of_ours, of_ours.entries(of_ours.commit()), place)
    git = Git(place, **NAMED)
    git.ask("init", "-q", "-b", "main")
    commit(place, "The program as it was")
    list(give_packages(ROOT, place))
    programs = programs_of(ROOT)
    give_programs(programs, place / BUILT)
    # The judge looks for the libraries of Rust beside the first checkout, and that is this one.
    (place / ".cache/cargo").symlink_to(tools_of(ROOT, programs).cache / "cargo")
    mistake = edited(case.mistake, place)
    for path, text in mistake.items():
        (place / path).write_text(text, encoding="utf-8")
    for path in (*case.gone, *case.held):
        (place / path).unlink()
    if is_compiled(mistake):
        build(place)
    return commit(place, "The mistake")


def is_compiled(paths: Iterable[str]) -> bool:
    return any(path.startswith("crates/") for path in paths)


def build(place: Path) -> None:
    """The programs of this checkout, from its own sources. A few minutes, the first time."""
    words = ["cargo", "build", "--offline", "--locked", "--workspace", "--quiet"]
    env = {**os.environ, **caches(place)}
    done = subprocess.run(words, cwd=place, env=env, capture_output=True, text=True, check=False)
    if done.returncode != 0:
        why = done.stderr.strip()[-600:]
        raise ExperimentError("ERR_CORE_BUILD", f"the copy cannot be built: {why}")


def caches(place: Path) -> dict[str, str]:
    """Where Rust finds its libraries for this checkout, and where it builds."""
    return {"CARGO_HOME": str(place / ".cache/cargo"), "CARGO_TARGET_DIR": str(place / TARGET)}


def commit(place: Path, words: str) -> str:
    git = Git(place, **NAMED)
    left_out = [f":(exclude,glob)**/{name}" for name in BESIDE]
    left_out += [f":(exclude,glob)**/{name}/**" for name in BESIDE]
    # A file that `.gitignore` names can still belong to the program.
    git.ask("add", "-A", "-f", "--", ".", *left_out)
    git.ask("commit", "-q", "--no-verify", "--no-gpg-sign", "-m", words)
    return git.commit()


def around(place: Path) -> Mapping[str, str]:
    """What a program needs around it so that it is the one of this checkout."""
    return {
        **os.environ,
        "PYTHONPATH": str(place / "python"),
        "HARNESS_KERNEL_BIN": str(place / BUILT / "harness-kernel"),
    }
