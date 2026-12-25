"""Every commit of a pull request carries the sign-off of its author (DCO, plan §16.1).

CI runs it as `signoff.py BASE HEAD`.
Exit 0: all signed. 1: a sign-off is missing. 2: could not run.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev.repo import DEFAULT_ROOT, CheckError, git

FORMAT = "%H%x1f%ae%x1f%(trailers:key=Signed-off-by,valueonly,separator=%x2C)%x1e"


def unsigned(root: Path, base: str, head: str) -> tuple[list[str], int]:
    """Commits without a sign-off, and the number of commits that were read."""
    log = git(root, "log", "--no-merges", f"--format={FORMAT}", f"{base}..{head}")
    commits = [entry.strip("\n").split("\x1f") for entry in log.split("\x1e") if entry.strip()]
    found: list[str] = []
    for commit, author, signers in commits:
        mails = {mail.lower() for mail in re.findall(r"<([^<>]+)>", signers)}
        if author.lower() not in mails:
            found.append(commit[:12])
    return found, len(commits)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("head")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    options = parser.parse_args(argv)
    try:
        found, count = unsigned(options.root.resolve(), options.base, options.head)
        if not count:
            raise CheckError("found no commit between the two revisions")
    except CheckError as error:
        print(f"signoff: could not run: {error}", file=sys.stderr)
        return 2
    for line in found:
        print(f"{line}: not signed off by its author; use `git commit -s`")
    print(f"signoff: {len(found)} of {count} commit(s) not signed off", file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
