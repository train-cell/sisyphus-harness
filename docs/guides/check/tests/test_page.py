"""Whoever installs from a text of ours gets the page that `web` opens, too (audit-1 M2)."""

from __future__ import annotations

import re
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from doc_check.brand import REPO
from doc_check.clone import SETUP
from doc_check.home import TEST_KERNEL, new_home, remove_home
from doc_check.page import page_problems

PAGE = "(source scripts/env.sh && pnpm --filter @harness/web build)"
FENCE = re.compile(r"^```bash\n(.*?)^```$", re.MULTILINE | re.DOTALL)


def test_every_text_that_builds_the_program_builds_its_page_as_well() -> None:
    listed = subprocess.run(
        ["git", "-C", str(REPO), "ls-files", "*.md"], capture_output=True, text=True, check=True
    )
    installs = [
        (name, block)
        for name in listed.stdout.split()
        for block in FENCE.findall((REPO / name).read_text("utf-8"))
        if SETUP in block and "cargo build --locked --release --workspace" in block
    ]
    assert len(installs) >= 4
    assert [name for name, block in installs if PAGE not in block] == []


@pytest.fixture
def home() -> Iterator[Path]:
    found = new_home()
    yield found
    remove_home(found)


# stands in: the program of a clone, which would need the packages and the build of a real one. The
# walk of `fresh_clone.py` opens the page of the real one.
def clone_that_says(root: Path, program: str) -> Path:
    place = root / "packages" / "cli" / "src"
    place.mkdir(parents=True)
    (place / "bin.ts").write_text(program, "utf-8")
    return root


SERVES = """
import { createServer } from "node:http";
const page = createServer((ask, answer) => {
  const found = { "/": ["text/html", PAGE], "/assets/a.js": ["text/javascript", "1"] }[ask.url];
  if (found === undefined) return answer.writeHead(404).end();
  answer.writeHead(200, { "content-type": found[0] }).end(found[1]);
}).listen(0, "127.0.0.1", () => {
  console.log(JSON.stringify({ url: `http://127.0.0.1:${page.address().port}/` }));
});
process.stdin.resume().on("end", () => process.exit(0));
"""


def serving(root: Path, page: str) -> Path:
    return clone_that_says(root, f"const PAGE = {page!r};\n{SERVES}")


def test_a_clone_without_its_page_is_named_with_the_words_of_the_program(
    tmp_path: Path, home: Path
) -> None:
    clone = clone_that_says(
        tmp_path, 'console.error("the page is not built yet"); process.exit(6);'
    )
    problems = page_problems("README.md", clone, home)
    assert [one.text for one in problems] == [
        "`web --port 0 --json --stop-when-stdin-closes` opens no page: the page is not built yet"
    ]


def test_a_page_that_opens_with_all_that_it_asks_for_is_no_problem(
    tmp_path: Path, home: Path
) -> None:
    clone = serving(tmp_path, '<script type="module" src="/assets/a.js"></script>')
    assert page_problems("README.md", clone, home) == []


def test_a_page_whose_program_does_not_come_is_a_problem(tmp_path: Path, home: Path) -> None:
    clone = serving(
        tmp_path,
        '<script src="/assets/a.js"></script><link rel="stylesheet" href="/assets/b.css">',
    )
    problems = page_problems("README.md", clone, home)
    assert [one.text for one in problems] == ["/assets/b.css of the page: answer 404"]


def test_the_kernel_of_the_look_is_the_one_for_tests() -> None:
    # The one for a person would write into the keychain of whoever runs the walk.
    assert "debug" in TEST_KERNEL["HARNESS_KERNEL_BIN"]
