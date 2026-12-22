"""List, seal and verify the files of Ring 0 (plan §6.3).

Used by scripts/seal_ring0.sh and by the git hook. Standard library only, so that the check does
not depend on anything that it protects.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import tomllib
from fnmatch import fnmatchcase
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev.repo import CheckError, tracked_and_new_files

SEAL = "policy/RING0.sha256"


def patterns(root: Path) -> list[str]:
    data = tomllib.loads((root / "policy" / "ring0.toml").read_text(encoding="utf-8"))
    return [str(item) for item in data["paths"]]


def is_ring0(name: str, rules: list[str]) -> bool:
    folded = name.casefold()
    return any(fnmatchcase(folded, rule.casefold()) for rule in rules)


def ring0_files(root: Path) -> list[str]:
    rules = patterns(root)
    return [n for n in tracked_and_new_files(root) if is_ring0(n, rules) and n != SEAL]


def digests(root: Path) -> dict[str, str]:
    return {
        name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in ring0_files(root)
    }


def render(values: dict[str, str]) -> str:
    return "".join(f"{value}  {name}\n" for name, value in sorted(values.items()))


def differences(root: Path) -> list[str]:
    path = root / SEAL
    if not path.is_file():
        return ["Ring 0 is not sealed"]
    sealed = {
        line[66:]: line[:64] for line in path.read_text(encoding="utf-8").splitlines() if line
    }
    current = digests(root)
    found = [
        f"changed: {n}" for n in sorted(sealed.keys() & current.keys()) if sealed[n] != current[n]
    ]
    found += [f"missing: {name}" for name in sorted(sealed.keys() - current.keys())]
    found += [f"new: {name}" for name in sorted(current.keys() - sealed.keys())]
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--list", action="store_true")
    group.add_argument("--verify", action="store_true")
    group.add_argument("--write", action="store_true")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        if options.list:
            names = ring0_files(root)
            print("\n".join(names))
            print(f"{len(names)} files belong to Ring 0")
            return 0
        if options.write:
            values = digests(root)
            (root / SEAL).write_text(render(values), encoding="utf-8")
            print(f"Ring 0 is sealed: {len(values)} files in {SEAL}. Commit this file yourself.")
            return 0
        found = differences(root)
    except (CheckError, OSError, KeyError, ValueError) as error:
        print(f"ring0: could not run: {error}", file=sys.stderr)
        return 2
    print("\n".join(found) if found else "Ring 0 matches its seal")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
