#!/usr/bin/env python3.12
"""Write docs/PLAN.md: the plan without its private parts (plan §19.6).

Left out: Appendix G (local notes) and the local measurements in Appendix F. `--check` proves that
the public copy holds none of it, and that it is up to date when the private original is present.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.repo import DEFAULT_ROOT, git

SOURCE = "MASTER-PLAN.local.md"
TARGET = "docs/PLAN.md"
NOTE = (
    "> This is the public copy of the plan. Appendix G (local notes) and the private measurements\n"
    "> of Appendix F were removed by `scripts/public_plan.py`.\n"
)
PRIVATE_MARKERS = (
    re.compile(r"(?m)^## Appendix G\b"),
    re.compile(r"(?m)^### Local measurements\b"),
    re.compile(r"\bF0(?:26|36|42|46|49|51) (?:·|by task|,)"),
)


def cut_section(text: str, heading: str) -> str:
    """Remove a heading and everything below it, up to the next heading of its level."""
    lines = text.splitlines(keepends=True)
    level = len(heading) - len(heading.lstrip("#"))
    kept: list[str] = []
    cutting = False
    in_code = False
    for line in lines:
        if line.startswith("```"):
            in_code = not in_code
        found = re.match(r"(#+) ", line) if not in_code else None
        if found and line.startswith(heading):
            cutting = True
            continue
        if cutting and found and len(found.group(1)) <= level:
            cutting = False
        if not cutting:
            kept.append(line)
    return "".join(kept)


def make_public(text: str) -> str:
    text = cut_section(text, "## Appendix G ")
    text = cut_section(text, "### Local measurements ")
    first, rest = text.split("\n", 1)
    return f"{first}\n\n{NOTE}{rest.rstrip()}\n"


def private_parts(text: str) -> list[str]:
    return [pattern.pattern for pattern in PRIVATE_MARKERS if pattern.search(text)]


def find_source(root: Path) -> Path | None:
    common = Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").strip())
    for folder in (root, common.parent):
        if (folder / SOURCE).is_file():
            return folder / SOURCE
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--check", action="store_true")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    target = root / TARGET
    source = find_source(root)
    if not options.check:
        if source is None:
            print(f"public_plan: {SOURCE} is not here; nothing was written", file=sys.stderr)
            return 2
        target.write_text(make_public(source.read_text(encoding="utf-8")), encoding="utf-8")
        return 0
    if not target.is_file():
        print(f"public_plan: {TARGET} is missing", file=sys.stderr)
        return 1
    current = target.read_text(encoding="utf-8")
    problems = [f"{TARGET}: holds a private part: {name}" for name in private_parts(current)]
    if source and make_public(source.read_text(encoding="utf-8")) != current:
        problems.append(f"{TARGET}: differs from the plan; run `scripts/public_plan.py`")
    for problem in problems:
        print(problem)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
