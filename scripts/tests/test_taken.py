"""`reuse/TAKEN.md` has every point of the plan (section 3.1), and what it names is there."""

import re
import subprocess
import tomllib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
NAME = re.compile(r"`([^`]+)`")
TITLE = re.compile(r"`([^`]+?)(?:::([^`]+))?`")
#: Packages of the programs from which we take ideas only, or nothing.
CLOSED = ("claude-code", "antigravity", "oh-my-opencode", "oh-my-openagent")


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def rows(page: str, heading: str) -> list[list[str]]:
    """The rows of the first table below a heading, without its two head lines."""
    part = page.partition(f"\n{heading}")[2].partition("\n|")[2].partition("\n\n")[0]
    return [[cell.strip() for cell in line.strip("| ").split(" | ")] for line in part.split("\n|")][
        2:
    ]


def planned() -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """What the plan takes, point by point, and what it leaves out."""
    taken, left = [], []
    for name, _license, takes, leaves in rows(text("docs/PLAN.md"), "### 3.1 "):
        source = re.sub(r"\*\*(.+?)\*\*.*", r"\1", name)
        points = re.split(r"; |, ", takes.removeprefix("Ideas only: "))
        taken += [(source, point) for point in points]
        left.append((source, leaves))
    return taken, left


def test_every_point_of_the_plan_has_its_row_and_no_row_is_made_up() -> None:
    taken, left = planned()
    page = text("reuse/TAKEN.md")
    assert len(taken) > 30, "the table of the plan is read"
    assert [(row[0], row[1]) for row in rows(page, "## Taken")] == taken
    assert [(row[0], row[1]) for row in rows(page, "## Left out")] == left


def test_what_a_row_names_is_there() -> None:
    page = text("reuse/TAKEN.md")
    missing = []
    for row in rows(page, "## Taken"):
        assert row[2] in {"Package", "Copied", "Behavior", "Idea", "Nothing"}, row
        missing += [path for path in NAME.findall(row[3]) if not (ROOT / path).exists()]
    for row in rows(page, "## Taken") + rows(page, "## Left out"):
        tests = TITLE.findall(row[-1])
        assert tests, row
        for path, title in tests:
            if not (ROOT / path).is_file() or title not in text(path):
                missing.append(f"{path}::{title}")
    assert missing == []


def test_the_word_of_each_row_is_what_the_manifests_say() -> None:
    for source, point, how, where, _test in rows(text("reuse/TAKEN.md"), "## Taken"):
        [path] = NAME.findall(where)
        if how == "Package":
            name = NAME.findall(point)[0]
            assert re.search(rf'"@earendil-works/{name}": "\d+\.\d+\.\d+"', text(path)), point
        if how == "Copied":
            assert path in {file["path"] for file in manifest()["file"]}, (source, point)


def manifest() -> dict[str, Any]:
    return tomllib.loads(text("reuse/MANIFEST.toml"))


def test_files_come_only_from_the_four_open_sources() -> None:
    known = manifest()
    assert set(known["sources"]) == {"pi", "oh-my-pi", "codex", "hermes"}
    assert {file["source"] for file in known["file"]} <= set(known["sources"])


def test_no_package_of_a_closed_program_is_locked() -> None:
    for lock in ["pnpm-lock.yaml", "uv.lock", "Cargo.lock", "apps/desktop/Cargo.lock"]:
        locked = text(lock)
        assert [name for name in CLOSED if name in locked] == [], lock


def test_nothing_in_the_code_names_the_source_that_gives_nothing() -> None:
    asked = ["git", "grep", "--untracked", "-liE", "oh-my-(opencode|openagent)"]
    found = subprocess.run(asked, cwd=ROOT, capture_output=True, text=True, check=False)
    assert found.returncode == 0, found.stderr
    ours = {
        "scripts/tests/test_taken.py",
        "reuse/TAKEN.md",
        "docs/PLAN.md",
        "docs/trace/gate-M8.md",
    }
    assert set(found.stdout.split()) <= ours
