"""The writer and the loader agree: quotes, backslashes and Greek survive a round trip."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest
from harness_eval.graders.authoring import toml_string, write_task
from harness_eval.graders.model import Answer, Creation, Edit, Equivalent, Expected
from harness_eval.graders.spec import TaskSpecError, load_task
from tests.harness_eval.graders.conftest import code_draft, question_draft

TRICKY = "a = '''quoted'''\npath = 'C:\\\\tmp\\\\x'\nτίτλος: \"Ναι\"\tend'\n"


def test_toml_string_round_trips_hard_text() -> None:
    for text in [
        "",
        "'",
        "''",
        "a'''b",
        "a\rb",
        "a\0b",
        "\n\na",
        "tab\tend",
        "μνήμη 0,0825",
        "back\\slash",
        TRICKY,
    ]:
        assert tomllib.loads(f"v = {toml_string(text)}")["v"] == text


def test_multiline_answers_round_trip_through_the_loader(tmp_path: Path) -> None:
    draft = code_draft()
    draft["bad"][0]["edit"] = [{"path": "calc/add.py", "find": "a - b", "replace": TRICKY}]
    folder = tmp_path / draft["id"]
    write_task(folder, draft)
    task = load_task(folder)
    assert task.bad[0].edits[0].replace == TRICKY


def test_writer_refuses_an_existing_task_folder(tmp_path: Path) -> None:
    draft = code_draft()
    folder = tmp_path / draft["id"]
    write_task(folder, draft)
    with pytest.raises(FileExistsError, match="ERR_TASK_EXISTS"):
        write_task(folder, draft)


def test_plain_text_is_written_as_it_reads() -> None:
    assert toml_string("a b\n\tc") == "'''\na b\n\tc'''"


def test_every_part_of_a_draft_reaches_the_loader(tmp_path: Path) -> None:
    draft = code_draft()
    draft |= {"twin_of": "py-other", "protected": True, "time_limit_s": 99, "token_limit": 5000}
    draft["structure"] = '[[unchanged]]\nfile = "calc/add.py"\nname = "add"\n'
    draft["expected"]["large"] = {"checked": True}
    draft["check"] = "def check(outputs):\n    return []\n"
    entry = 'file = "calc/add.py"\nchange = "a => b"\nreason = "a"\n'
    draft["equivalent"] = f"[[equivalent]]\n{entry}"
    draft["bad"][0] |= {
        "base": "good",
        "edit": [{"path": "calc/add.py", "find": "a + b", "replace": "3"}],
        "create": [{"path": "new/a.txt", "text": "a\n"}],
        "delete": ["tests/test_add.py"],
        "final_text": "done",
    }
    write_task(tmp_path / "a" / draft["id"], draft)
    task = load_task(tmp_path / "a" / draft["id"])
    assert (task.twin_of, task.protected, task.time_limit_s, task.token_limit) == (
        "py-other",
        True,
        99,
        5000,
    )
    assert task.cases == {
        "small": Expected(value=3),
        "negative": Expected(value=-3),
        "large": Expected(is_checked=True),
    }
    assert (task.check, task.equivalent) == (
        draft["check"],
        (Equivalent("calc/add.py", "a => b", "a"),),
    )
    assert task.structure is not None
    assert task.structure.unchanged[0].name == "add"
    assert task.bad[0] == Answer(
        "hard-coded",
        "hard-coded is wrong",
        "cases",
        "good",
        (Edit("calc/add.py", "a + b", "3"),),
        (Creation("new/a.txt", "a\n"),),
        ("tests/test_add.py",),
        "done",
    )


def test_a_test_that_the_draft_does_not_have_is_left_to_the_loader(tmp_path: Path) -> None:
    draft = code_draft()
    draft["tests"].append("tests/test_none.py")
    write_task(tmp_path / draft["id"], draft)
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_TESTS"):
        load_task(tmp_path / draft["id"])


def test_writer_output_is_byte_stable(tmp_path: Path) -> None:
    first, second = tmp_path / "one" / "py-add-sum", tmp_path / "two" / "py-add-sum"
    write_task(first, code_draft())
    write_task(second, code_draft())
    for path in sorted(p.relative_to(first) for p in first.rglob("*") if p.is_file()):
        assert (first / path).read_bytes() == (second / path).read_bytes()


def test_every_accepted_answer_reaches_the_loader(tmp_path: Path) -> None:
    draft = question_draft()
    draft["answer"]["value"] = [5, "πέντε", {"a": [None, 1.5]}]
    write_task(tmp_path / draft["id"], draft)
    answer = load_task(tmp_path / draft["id"]).answer
    assert answer is not None
    assert answer["value"] == (5, "πέντε", {"a": [None, 1.5]})
    text = (tmp_path / draft["id"] / "grader" / "answer.json").read_text(encoding="utf-8")
    assert '  "value": [5, "πέντε", {"a": [null, 1.5]}]\n}\n' in text


@pytest.mark.parametrize("key", ["hidden", "facts", "tests_expected"])
def test_a_draft_with_an_unknown_key_is_refused_before_anything_is_written(
    tmp_path: Path, key: str
) -> None:
    draft = code_draft()
    draft[key] = {}
    with pytest.raises(ValueError, match=f"ERR_TASK_DRAFT: unknown keys {key}"):
        write_task(tmp_path / draft["id"], draft)
    assert not (tmp_path / draft["id"]).exists()
