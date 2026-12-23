"""The writer and the loader agree: quotes, backslashes and Greek survive a round trip."""

from __future__ import annotations

import tomllib
from pathlib import Path

from harness_eval.graders.authoring import toml_string, write_task
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft

TRICKY = "a = '''quoted'''\npath = 'C:\\\\tmp\\\\x'\nτίτλος: \"Ναι\"\tend'\n"


def test_toml_string_round_trips_hard_text() -> None:
    for text in ["", "'", "a'''b", "tab\tend", "μνήμη 0,0825", "back\\slash", TRICKY]:
        assert tomllib.loads(f"v = {toml_string(text)}")["v"] == text


def test_multiline_answers_round_trip_through_the_loader(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"][0]["edit"] = [{"path": "calc/add.py", "find": "a - b", "replace": TRICKY}]
    folder = tmp_path / draft["id"]
    write_task(folder, draft)
    task = load_task(folder)
    assert task.bad[0].edits[0].replace == TRICKY


def test_writer_refuses_an_existing_task_folder(tmp_path: Path) -> None:
    import pytest

    draft = code_draft()
    folder = tmp_path / draft["id"]
    write_task(folder, draft)
    with pytest.raises(FileExistsError):
        write_task(folder, draft)


def test_writer_output_is_byte_stable(tmp_path: Path) -> None:
    first, second = tmp_path / "one" / "py-add-sum", tmp_path / "two" / "py-add-sum"
    write_task(first, code_draft())
    write_task(second, code_draft())
    for path in sorted(p.relative_to(first) for p in first.rglob("*") if p.is_file()):
        assert (first / path).read_bytes() == (second / path).read_bytes()
