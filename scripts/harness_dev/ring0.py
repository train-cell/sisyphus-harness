"""List, seal and verify the files of Ring 0 (plan §6.3).

Used by scripts/seal_ring0.sh and by the git hook. Standard library only, so that the check does
not depend on anything that it protects.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import posixpath
import sys
import tomllib
import unicodedata
from fnmatch import fnmatchcase
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev.repo import CheckError, committed, git, tracked_and_new_files

SEAL = "policy/RING0.sha256"
RULES = "policy/ring0.toml"
GUIDE = "docs/guides/RING0-REVIEW.md"
AGENT_MARKS = ("CLAUDECODE", "CODEX_SANDBOX", "HARNESS_AGENT")
NO_PERSON = 4


def parse_rules(text: str) -> list[str]:
    return [str(item) for item in tomllib.loads(text)["paths"]]


def patterns(root: Path) -> list[str]:
    return parse_rules((root / RULES).read_text(encoding="utf-8"))


def is_ring0(name: str, rules: list[str]) -> bool:
    """Compare like a disk that ignores case. `**/x` also means `x` at the top of the repository."""
    plain = unicodedata.normalize("NFC", name).replace("\\", "/")
    clean = posixpath.normpath(plain).casefold()
    if clean in {".", ".."} or clean.startswith(("/", "../")):
        # Not a path below the repository. An unknown place is never free to change.
        return True
    return any(matches(clean, rule.casefold()) for rule in rules)


def matches(name: str, rule: str) -> bool:
    forms = [rule, rule.removeprefix("**/")]
    # The folder itself belongs to Ring 0 too: it could be replaced by a link.
    forms += [form.removesuffix("/**") for form in forms]
    return any(fnmatchcase(name, form) for form in forms)


def ring0_files(root: Path) -> list[str]:
    rules = patterns(root)
    return [n for n in tracked_and_new_files(root) if is_ring0(n, rules) and n != SEAL]


def digests(root: Path) -> dict[str, str]:
    found: dict[str, str] = {}
    for name in ring0_files(root):
        if (root / name).is_symlink():
            raise CheckError(f"{name} is a link; Ring 0 holds real files only")
        found[name] = hashlib.sha256((root / name).read_bytes()).hexdigest()
    return found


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


def is_sealed(root: Path) -> bool:
    return (root / SEAL).is_file() or committed(root, SEAL) is not None


def staged_ring0(root: Path) -> list[str]:
    """Protected files that the next commit would change, once Ring 0 is sealed.

    Seal and rules are read from the last commit too, so a change that takes them away is seen.
    Without rename detection a moved file also shows the place that it left.

    This is a help and no wall. The hook and this file are started as they lie on the disk, and git
    does not start it for a merge, a cherry-pick, a rebase or `--no-verify`. What has gone past is
    found afterwards: by the full check, by the next `scripts/land.sh`, and by the kernel before
    each automatic step. These compare what stands in the files, not the right to start them.
    """
    if not is_sealed(root):
        return []
    rules = [*patterns(root), *parse_rules(committed(root, RULES) or "paths = []")]
    names = git(root, "diff", "--cached", "--name-only", "--no-renames", "-z").split("\0")
    return [name for name in names if name and is_ring0(name, rules)]


def changed_since(root: Path, base: str) -> list[str]:
    """Protected files that differ between a commit and the last one, by the rules of that commit.

    Git compares, so this sees what the seal does not hold: the right to start a file, and another
    repository in its place, of which nothing is on the disk yet.
    """
    rules = parse_rules(git(root, "show", f"{base}:{RULES}"))
    words = ("diff-tree", "-r", "-z", "--name-only", "--no-renames", base, "HEAD")
    return [name for name in git(root, *words).split("\0") if name and is_ring0(name, rules)]


def seal(root: Path) -> int:
    """Only a person at a terminal gets past the first two questions."""
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        print("seal_ring0: refused. Only the owner seals Ring 0, at a terminal.", file=sys.stderr)
        return NO_PERSON
    if any(os.environ.get(name) for name in AGENT_MARKS):
        print("seal_ring0: refused. An agent session cannot seal Ring 0.", file=sys.stderr)
        return NO_PERSON
    if not (root / GUIDE).is_file():
        raise CheckError(f"{GUIDE} does not exist yet; there is nothing to review")
    if git(root, "status", "--porcelain").strip():
        raise CheckError("commit or remove your changes first")
    values = digests(root)
    print(f"You are about to seal Ring 0: {len(values)} files. Afterwards only a person may")
    print(f"change them. Read {GUIDE} first.")
    if input("Type SEAL to continue: ") != "SEAL":
        print("seal_ring0: nothing was changed.", file=sys.stderr)
        return 3
    (root / SEAL).write_text(render(values), encoding="utf-8")
    print(f"Ring 0 is sealed in {SEAL}. Commit this file yourself:")
    print(f"  git add {SEAL} && HARNESS_RING0_HUMAN=1 git commit")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--list", action="store_true", help="show the files of Ring 0")
    group.add_argument("--verify", action="store_true", help="compare the files with the seal")
    group.add_argument("--staged", action="store_true", help="show sealed files in the next commit")
    group.add_argument("--since", metavar="COMMIT", help="show its files that changed since then")
    group.add_argument("--write", action="store_true", help="seal, after a typed confirmation")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        if options.write:
            return seal(root)
        if options.list:
            names = ring0_files(root)
            print("\n".join(names))
            print(f"{len(names)} files belong to Ring 0")
            return 0
        if options.since is not None:
            found = changed_since(root, options.since)
        else:
            found = staged_ring0(root) if options.staged else differences(root)
    except (CheckError, OSError, EOFError, KeyError, ValueError) as error:
        print(f"ring0: could not run: {error}", file=sys.stderr)
        return 2
    if found or options.verify:
        print("\n".join(found) if found else "Ring 0 matches its seal")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
