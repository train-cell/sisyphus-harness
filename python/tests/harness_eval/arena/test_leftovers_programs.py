"""Which programs are proven to be ours because they lie in a folder that only we have filled. These
tests ask, and send a signal only to what they have started themselves, by its handle."""

from __future__ import annotations

import os
import shutil
import subprocess
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path

import pytest
from harness_eval.arena.leftovers import programs_in
from harness_eval.arena.processes import process_table
from tests.harness_protocol.client_support import kernel_binary


@pytest.fixture
def ending() -> Iterator[ExitStack]:
    with ExitStack() as stack:
        yield stack


def started(ending: ExitStack, words: list[str], where: Path) -> int:
    """A program that waits for a line, which never comes."""
    program = subprocess.Popen(words, cwd=where, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
    ending.callback(program.wait)
    ending.callback(program.kill)
    return program.pid


def test_only_a_new_program_from_the_folder_is_ours(tmp_path: Path, ending: ExitStack) -> None:
    code = kernel_binary().with_name("harness-code")
    ours, other = tmp_path / "ours", tmp_path / "ours-not"
    for folder in (ours, other):
        folder.mkdir()
        shutil.copy2(code, folder / "program")
    waits = str(tmp_path)
    before = started(ending, [str(ours / "program"), waits], tmp_path)
    known = process_table()
    assert before in known
    new = started(ending, [str(ours / "program"), waits], tmp_path)
    # The same program from a folder whose name only begins like ours. It has one name, unlike the
    # one below that is linked.
    shutil.copy2(code, other / "alone")
    beside = started(ending, [str(other / "alone"), waits], tmp_path)
    # A person who looks around in the folder, and one who has a file of it open.
    looking = started(ending, ["/bin/cat"], ours)
    # A program from outside that has a second name in the folder.
    os.link(other / "program", ours / "same")
    linked = started(ending, [str(ours / "same"), waits], tmp_path)
    naming = started(ending, ["/usr/bin/tail", "-f", str(ours / "program")], tmp_path)
    everyone = process_table()
    assert {new, beside, looking, linked, naming} <= set(everyone)
    assert [one.pid for one in programs_in(ours, known)] == [new]
    # Without a list from before the run there is no proof that it began later, so all are named.
    assert {one.pid for one in programs_in(ours, {})} == {before, new}
