"""The check of a folder of documentation: every Markdown file, its code blocks and its links.

Run it with `python3.12 docs/guides/check/run.py`. Its exit code is 0 when nothing is wrong, and 1
when a problem stands in a file. Each problem names its file and its line.
"""

from __future__ import annotations

import argparse
import os
import tomllib
from collections import Counter
from pathlib import Path

from doc_check.blocks import find_blocks
from doc_check.brand import REPO, brand_of
from doc_check.links import check_links, links_in
from doc_check.model import COMPARED, Outside, Problem
from doc_check.runs import run_block

ENDS = "docs/guides/check/ends.toml"
SKIPPED = frozenset({".git", ".cache", ".venv", "node_modules", ".worktrees", "vendor", "target"})


def markdown_files(root: Path) -> list[str]:
    """Every Markdown file under the root, as slash paths, without the folders that are not ours."""
    found: list[str] = []
    for folder, folders, names in os.walk(root):
        folders[:] = sorted(name for name in folders if name not in SKIPPED)
        for name in names:
            if name.endswith(".md"):
                found.append((Path(folder) / name).relative_to(root).as_posix())
    return sorted(found)


def command_name(root: Path) -> str:
    """The command name of the program, from brand.toml of the folder that is checked."""
    return brand_of(root)["command"]


def ends_outside(file: Path) -> list[Outside]:
    """The ends of the blocks whose file nobody may mark. Without the file there are none."""
    if not file.is_file():
        return []
    entries = tomllib.loads(file.read_text(encoding="utf-8")).get("end", [])
    return [
        Outside(entry["path"], entry["language"], entry.get("starts", ""), entry["end"])
        for entry in entries
    ]


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="docs-check", description=__doc__.split("\n", 1)[0])
    parser.add_argument("--root", type=Path, default=REPO, help="the folder to check")
    parser.add_argument(
        "--cache",
        type=Path,
        default=None,
        help="a folder with a short path for the homes",
    )
    parser.add_argument(
        "--ends",
        type=Path,
        default=None,
        help=f"the ends of the blocks whose file nobody may mark, else {ENDS} in the folder",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()
    cache = args.cache.resolve() if args.cache else None
    program = ["node", str(REPO / "packages" / "cli" / "src" / "bin.ts")]
    command = command_name(root)
    outside = ends_outside(args.ends or root / ENDS)
    unused = set(outside)
    problems: list[Problem] = []
    ends: Counter[str] = Counter()
    link_count = 0
    for path in markdown_files(root):
        text = (root / path).read_text(encoding="utf-8")
        blocks, found = find_blocks(path, text, outside)
        for block in blocks:
            unused -= {one for one in outside if one.fits(path, block.language, block.body)}
        problems.extend(found)
        problems.extend(check_links(root, path, text))
        link_count += len(links_in(text))
        for block in blocks:
            ends[block.kind] += 1
            for message in run_block(block, program, cache, command=command):
                problems.append(Problem(path, block.line, message))
    for one in unused:
        said = f"ends.toml names a {one.language} block that is not there: {one.starts}"
        problems.append(Problem(one.path, 0, said.rstrip(": ")))
    for problem in sorted(problems, key=lambda item: (item.path, item.line, item.text)):
        print(problem)
    compared = sum(ends[end] for end in COMPARED)
    print(f"blocks: {ends['run']} run, {compared} only compared, {ends['reason']} with a reason")
    count = ends.total()
    print(f"docs check: {count} block(s), {link_count} link(s), {len(problems)} problem(s)")
    return 1 if problems else 0
