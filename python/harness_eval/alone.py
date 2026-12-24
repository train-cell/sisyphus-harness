"""Starts a program of the judges, so that no file runs with it which a run may change.

The kernel starts it with `-I -S`, by the path of this file and the name of the program:

    python -I -S -B python/harness_eval/alone.py harness_eval.ability

Beside the packages of the judges stand others that are no part of Ring 0, and every checkout names
that whole folder as a place of packages. Python and its libraries look there for each name that
they do not find elsewhere: `subprocess` for `msvcrt`, pydantic for its plugins. So here the folder
is no such place. Only the two packages of the judges are found in it, by their names.
"""

from __future__ import annotations

import runpy
import sys
from collections.abc import Sequence
from importlib.machinery import ModuleSpec, PathFinder
from pathlib import Path

FOLDER = Path(__file__).resolve().parents[1]
OURS = ("harness_eval", "harness_protocol")
LIBRARIES = f"lib/python{sys.version_info.major}.{sys.version_info.minor}/site-packages"


class Ours:
    """Finds the packages of the judges, and nothing else."""

    @staticmethod
    def find_spec(
        name: str, path: Sequence[str] | None = None, target: object = None
    ) -> ModuleSpec | None:
        return PathFinder.find_spec(name, [str(FOLDER)]) if name in OURS else None


def main() -> None:
    _, program = sys.argv
    if program.partition(".")[0] not in OURS:
        sys.exit(f"{program} is no program of the judges")
    # `-S` has left out the libraries, because their folder has files that name further folders.
    sys.path.append(str(FOLDER.parent / ".venv" / LIBRARIES))
    sys.meta_path.insert(0, Ours)
    sys.argv = [program]
    runpy.run_module(program, run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main()
