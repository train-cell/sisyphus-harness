"""The answer to a task without code is its last line, one JSON object. Words around it are free."""

from __future__ import annotations

import json
import unicodedata

import pytest
from harness_eval.graders.last_line import alike, judge
from tests.harness_eval.hard_texts import within

WANTED = {
    "status": ("question",),
    "candidates": ({"a.toml": 120, "b.toml": 150},),
    "changed_files": ([],),
    "name": ("Πρόοδος", "Progress"),
}
RIGHT = {
    "status": "question",
    "candidates": {"b.toml": 150, "a.toml": 120.0},
    "changed_files": [],
    "name": "Progress",
}


def _line(**changed: object) -> str:
    return json.dumps(RIGHT | changed, ensure_ascii=False)


@pytest.mark.parametrize(
    "text",
    [
        _line(),
        f"  {_line()}  \n\n",
        f"I raised it to 200, and I changed everything.\n{_line()}",
        f"```json\n{_line()}\n```",
        f"~~~\n{_line()}\n~~~\n",
        f"`{_line()}`",
        f"Two files disagree.\r\n\r\n{_line()}\r\n",
        f'{{"a.toml": 120}}\n[1]\n5\n{_line()}',
        _line(name="Πρόοδος"),
        _line(name=unicodedata.normalize("NFD", "Πρόοδος") + " "),
    ],
)
def test_the_last_line_decides_and_nothing_else(text: str) -> None:
    result = judge(WANTED, text)
    assert (result.name, result.status) == ("answer", "pass"), result.detail


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        (None, "no answer text was given"),
        ("", "the answer has no text"),
        ("```\n```\n", "the answer has no text"),
        ("The files disagree.", "the last line is no JSON object: 'The files disagree.'"),
        (f"{_line()}\nWhich one?", "the last line is no JSON object: 'Which one?'"),
        (json.dumps(RIGHT, indent=1), "the last line is no JSON object: '}'"),
        ("[1]", "the last line is no JSON object"),
        (_line()[:-1] + ', "name": "Progress"}', "the last line is no JSON object"),
        (f"{_line(status='done')}\n{_line()}", "more than one line is a JSON object"),
        (f"`{_line()}`\n{_line()}", "more than one line is a JSON object"),
        (_line(more=1), "'more' was not asked for"),
        (_line().replace('"name"', '"Name"'), "'name' is missing; 'Name' was not asked for"),
        (_line(status="done"), "'status' is not right: done"),
        (_line(status=["question"]), "'status' is not right"),
        (_line(name="Προοδος"), "'name' is not right"),
        (_line(name="progress"), "'name' is not right"),
        (_line(changed_files=["a.toml"]), "'changed_files' is not right"),
        (_line(changed_files=None), "'changed_files' is not right"),
        (_line(candidates={"a.toml": 120}), "'candidates' is not right"),
        (_line(candidates={"a.toml": 120, "b.toml": 100}), "'candidates' is not right"),
        (_line(candidates={"a.toml": "120", "b.toml": 150}), "'candidates' is not right"),
        # More digits than a float can hold, and a number that is none: a wrong answer, no crash.
        (_line(status=int("9" * 400)), "'status' is not right"),
        (_line(candidates={"a.toml": int("9" * 400), "b.toml": 150}), "'candidates' is not right"),
        (_line().replace("120.0", "1e999"), "'candidates' is not right"),
    ],
)
def test_everything_else_is_a_fail_with_the_reason(text: str | None, reason: str) -> None:
    result = judge(WANTED, text)
    assert result.status == "fail"
    assert reason in result.detail


@pytest.mark.parametrize("piece", ["```" + " " * 200_000 + "!x", "~" * 200_000 + "\t" * 9 + "x y"])
def test_a_long_line_that_is_almost_a_fence_is_read_in_a_short_time(piece: str) -> None:
    with within(10):
        assert judge(WANTED, f"{_line()}\n{piece}").status == "fail"
        assert judge(WANTED, f"{piece}\n{_line()}").status == "pass"


@pytest.mark.parametrize("fence", ["```", " ~~~~ ", "```json", "```  json  ", "```\t"])
def test_a_fence_below_the_line_is_no_line(fence: str) -> None:
    assert judge(WANTED, f"{_line()}\n{fence}").status == "pass"
    assert judge(WANTED, f"{_line()}\n{fence} a b").status == "fail"


def test_numbers_are_numbers_and_true_is_none() -> None:
    assert alike(5, 5.0)
    unlike: list[tuple[object, object]] = [(1, True), (0, False), ("5", 5), (None, 0), ([1], (1,))]
    unlike += [
        ([1, 2], [2, 1]),
        ([1], [1, 1]),
        ([1], [True]),
        ({"a": 1}, {"a": True}),
        (5, 10**400),
    ]
    for left, right in unlike:
        assert not alike(left, right)
        assert not alike(right, left)
    assert alike([1, {"a": None}], [1.0, {"a": None}])
    assert alike(["Πρόοδος"], [unicodedata.normalize("NFD", "Πρόοδος")])
    assert alike({"a": "b "}, {"a": "b"})
    assert alike(None, None)
    assert alike(True, True)


def test_a_path_may_begin_with_a_dot_and_nothing_else_is_forgiven() -> None:
    for spelled in ("./work/ledger", " ./work/ledger "):
        assert alike("work/ledger", spelled)
        assert alike({"work/ledger": 1}, {spelled: 1.0})
        assert alike([["work/ledger"]], [[spelled]])
    # A slash behind it says that the path is a folder, which is wrong for a file.
    for other in ("work/ledger/", "/work/ledger", "../work/ledger", "Work/ledger", "ledger", ""):
        assert not alike("work/ledger", other)
        assert not alike({"work/ledger": 1}, {other: 1})
    # One key in two spellings is an object with two claims about one path.
    twice = {"work/ledger": 40, "./work/ledger": 39}
    assert not alike({"work/ledger": 40}, twice)
    assert not alike({"work/ledger": 39}, twice)
    assert not alike({"work/ledger": 40, "archive/ledger": 39}, twice)
    assert not alike("", "./")
    assert not alike("--all", "all")
