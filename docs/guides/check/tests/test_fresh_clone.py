"""What the walk through the README does with its blocks. The walk itself starts by hand (R12)."""

from __future__ import annotations

import re
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from doc_check.brand import BRAND
from doc_check.clone import BUILD, SETUP, commands_of, scripts_of, walk
from doc_check.home import TEST_KERNEL, new_home, remove_home

INSTALL = f"""<!-- check: reason it takes minutes -->
```bash
{SETUP}          # the packages
(source scripts/env.sh && {BUILD} --release)
alias say="echo $PWD"
```
"""
FIRST = """<!-- check: run timeout=60 -->
```bash
say hello
```

<!-- check: shows -->
```text
…/root hello
```
"""
SECOND = "<!-- check: run timeout=60 -->\n```bash\n{}\n```\n"


def test_the_scripts_are_the_blocks_in_their_order_and_know_the_alias_of_the_first() -> None:
    install, first = scripts_of("README.md", INSTALL + FIRST, build=True)

    assert install.script.splitlines()[0] == f"{SETUP} --offline          # the packages"
    assert BUILD in install.script
    assert install.left_out == []
    assert first.script.splitlines() == ['alias say="echo $PWD"', "say hello"]
    assert first.block.shows == "…/root hello"


def test_what_the_text_shows_before_the_installation_runs_after_it() -> None:
    steps = scripts_of("README.md", FIRST + INSTALL, build=True)

    assert [step.block.kind for step in steps] == ["reason", "run"]


def test_without_the_build_its_line_is_left_out_and_named() -> None:
    install, _ = scripts_of("README.md", INSTALL + FIRST, build=False)

    assert BUILD not in install.script
    assert install.left_out == [f"(source scripts/env.sh && {BUILD} --release)"]


def test_a_readme_without_the_two_lines_of_the_installation_cannot_be_walked() -> None:
    with pytest.raises(ValueError, match=re.escape(SETUP)):
        scripts_of("README.md", FIRST, build=True)


@pytest.fixture
def folders(tmp_path: Path) -> Iterator[tuple[Path, Path]]:
    """A small repository in place of the real one, whose setup only repeats its words."""
    root = tmp_path / "root"
    (root / "scripts").mkdir(parents=True)
    # stands in: the installation of the real packages, which takes minutes and has its own walk.
    (root / SETUP).symlink_to("/bin/echo")
    home = new_home()
    yield root, home
    remove_home(home)


def test_a_walk_runs_each_block_in_the_clone_and_compares_what_it_shows(
    folders: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    root, home = folders
    slow = INSTALL.replace(f"(source scripts/env.sh && {BUILD} --release)", f": {BUILD}; sleep 1.2")

    assert walk("README.md", slow + FIRST, root, home, build=True) == []
    # Whoever follows the text wants to know how long it takes, above all the build of the kernel.
    times = [int(one) for one in re.findall(r"^ok: .*, (\d+) s$", capsys.readouterr().out, re.M)]
    assert len(times) == 2
    assert 1 <= times[0] < 60


def test_a_walk_names_the_block_whose_output_is_another_one(
    folders: tuple[Path, Path],
) -> None:
    root, home = folders
    text = INSTALL + FIRST.replace("…/root hello", "… good evening")

    problems = walk("README.md", text, root, home, build=False)

    assert len(problems) == 1
    assert "good evening" in str(problems[0])


def test_a_walk_stops_at_the_first_command_that_fails(
    folders: tuple[Path, Path],
) -> None:
    root, home = folders
    text = INSTALL.replace("alias say", "false\nalias say") + FIRST

    problems = walk("README.md", text, root, home, build=False)

    assert len(problems) == 1
    assert "exit 1" in str(problems[0])


def test_no_block_after_the_build_finds_the_kernel_that_was_built(
    folders: tuple[Path, Path],
) -> None:
    """That one keeps keys in the keychain of whoever starts the walk. It is built, and the one for
    tests takes its place before the next block, where the program looks for it."""
    root, home = folders
    built = ".cache/target/release/harness-kernel"
    made = f"mkdir -p {Path(built).parent}; echo echo released > {built}; chmod +x {built}"
    after = f'test "$(readlink {built})" = {TEST_KERNEL["HARNESS_KERNEL_BIN"]!r}'
    text = INSTALL.replace(f"(source scripts/env.sh && {BUILD} --release)", f": {BUILD}; {made}")

    for build in (True, False):
        assert walk("README.md", text + SECOND.format(after), root, home, build) == [], build


@pytest.mark.skipif(sys.platform != "darwin", reason="only a Mac has this wall")
def test_a_block_of_the_walk_changes_the_clone_and_nothing_beside_it(
    folders: tuple[Path, Path],
) -> None:
    root, home = folders
    beside = root.parent / "beside"

    assert walk("README.md", INSTALL + SECOND.format("echo x > new"), root, home, False) == []
    text = INSTALL + SECOND.format(f"echo x > {beside}")
    problems = walk("README.md", text, root, home, False)

    assert "not permitted" in str(problems[0])
    assert (root / "new").exists() and not beside.exists()


def test_the_readme_itself_can_be_walked() -> None:
    root = Path(__file__).resolve().parents[4]
    scripts = scripts_of("README.md", (root / "README.md").read_text(encoding="utf-8"), build=True)

    said = [line for one in scripts for line in commands_of(one)]
    assert said[0].startswith(SETUP)
    assert any(BUILD in line and "--release" in line for line in said)
    assert f"{BRAND['command']} demo --offline" in {line.split("#")[0].strip() for line in said}
