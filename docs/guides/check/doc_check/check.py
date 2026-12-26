"""The check of a folder of documentation: every Markdown file, its code blocks and its links.

Run it with `python3.12 docs/guides/check/run.py`. Its exit code is 0 when nothing is wrong, and 1
when a problem stands in a file. Each problem names its file and its line.
"""

from __future__ import annotations

import argparse
import os
import tomllib
from pathlib import Path

from doc_check.blocks import find_blocks
from doc_check.links import check_links, links_in
from doc_check.model import Problem
from doc_check.runs import run_block

REPO = Path(__file__).resolve().parents[4]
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
    brand = root / "brand.toml"
    if not brand.is_file():
        return "sisyphus"
    return str(tomllib.loads(brand.read_text(encoding="utf-8"))["command"])


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="docs-check", description=__doc__.split("\n", 1)[0])
    parser.add_argument("--root", type=Path, default=REPO, help="the folder to check")
    parser.add_argument("--cache", type=Path, default=None, help="where the temporary homes go")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    cache = (args.cache or root / ".cache" / "check").resolve()
    program = ["node", str(REPO / "packages" / "cli" / "src" / "bin.ts")]
    command = command_name(root)
    problems: list[Problem] = []
    block_count = 0
    link_count = 0
    for path in markdown_files(root):
        text = (root / path).read_text(encoding="utf-8")
        blocks, found = find_blocks(path, text)
        problems.extend(found)
        problems.extend(check_links(root, path, text))
        link_count += len(links_in(text))
        block_count += len(blocks)
        for block in blocks:
            for message in run_block(block, program, cache, command=command):
                problems.append(Problem(path, block.line, message))
    for problem in sorted(problems, key=lambda item: (item.path, item.line, item.text)):
        print(problem)
    print(f"docs check: {block_count} block(s), {link_count} link(s), {len(problems)} problem(s)")
    return 1 if problems else 0
