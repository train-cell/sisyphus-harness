"""Finds stand-ins in the tests that nobody explains: scripts/find_doubles.py [--list] [PATH ...]

Exit 0: each one has its reason, or is in the list of what is made real later (LATER in
harness_dev/doubles.py). 1: some have none, or a line of that list is not needed any more. 2: it
could not run, which is never a pass.
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(1, str(Path(__file__).resolve().parents[1] / "python"))

from harness_dev.doubles import LATER, Double, doubles_of, split_later
from harness_dev.repo import DEFAULT_ROOT, CheckError, tracked_and_new_files


def package_of(name: str) -> str:
    parts = name.split("/")
    return "/".join(parts[:3] if parts[0] == "python" else parts[:2])


def chosen(names: list[str], paths: list[str]) -> list[str]:
    """The files at or below these paths. A path without any file is an error and not a pass."""
    if not paths:
        return names
    wanted = [path.rstrip("/") for path in paths]
    for path in wanted:
        if not any(name == path or name.startswith(f"{path}/") for name in names):
            raise CheckError(f"{path} is no file and no folder of this repository")
    return [n for n in names if any(n == path or n.startswith(f"{path}/") for path in wanted)]


def table(found: list[Double]) -> str:
    counts: Counter[tuple[str, str]] = Counter()
    for double in found:
        state = double.kind
        if double.only_watches:
            state = "only watched"
        elif double.reason is not None and double.kind != "limit":
            state += " (why)"
        counts[(package_of(double.path), state)] += 1
    rows = sorted({package for package, _ in counts})
    states = sorted({state for _, state in counts})
    lines = ["| | " + " | ".join(states) + " |"]
    lines += [
        f"| {row} | " + " | ".join(str(counts[(row, state)]) for state in states) + " |"
        for row in rows
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="find_doubles", description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--list", action="store_true", help="every stand-in, and the numbers")
    parser.add_argument("paths", nargs="*", help="files or folders; without one, all of them")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        files = tracked_and_new_files(root)
        found = doubles_of(root, chosen(files, options.paths), files)
    except (CheckError, OSError, ValueError, SyntaxError) as error:
        print(f"find_doubles: could not run: {error}", file=sys.stderr)
        return 2
    wrong, debt, stale = split_later(found, LATER)
    for double in found if options.list else wrong:
        print(double.render())
    if options.list:
        print(table(found))
    # Only who has read everything knows that nothing is left.
    old = [] if options.paths else stale
    for path in old:
        print(f"{path}: every test there has its reason now: take the line out of LATER")
    said = f"{len(wrong)} of {len(found)} without a reason, and {len(debt)} for later"
    print(f"find_doubles: {said}", file=sys.stderr)
    return 1 if wrong or old else 0


if __name__ == "__main__":
    sys.exit(main())
