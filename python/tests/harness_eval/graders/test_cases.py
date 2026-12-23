"""The comparison of what a program says with what is right, without any program."""

from __future__ import annotations

import json
from typing import Any

import pytest
from harness_eval.graders.cases import NotStrict, claims_of, judge, same, strict_json
from harness_eval.graders.model import Expected
from harness_eval.graders.processes import Ran

WANTED = {"one": Expected(value=1), "two": Expected(raises=("ValueError",))}
ONE = {"name": "one", "value": 1}
TWO = {"name": "two", "raises": ["ValueError"]}


def _said(*claims: object, code: int = 0, problem: str = "") -> Ran:
    return Ran(code, "".join(f"\ncase: {json.dumps(item)}\n" for item in claims), problem)


def test_each_case_reported_once_with_the_right_content_passes() -> None:
    result = judge(WANTED, None, _said(TWO, ONE))
    assert (result.name, result.status) == ("cases", "pass")
    assert result.detail == "2 case(s) gave the right value"


@pytest.mark.parametrize(
    ("ran", "reason"),
    [
        (_said(ONE), "'two' was not reported"),
        (_said(), "'one' was not reported; 'two' was not reported"),
        (_said(ONE, TWO, ONE), "'one' was reported twice"),
        (_said(ONE, TWO, {"name": "three", "value": 1}), "'three' is no case of this task"),
        (_said(ONE | {"value": 2}, TWO), "'one' gave the value 2, which is not right"),
        (_said({"name": "one", "raises": ["KeyError"]}, TWO), "'one' gave the error KeyError"),
        (_said(ONE, {"name": "two", "value": "ValueError"}), "'two' gave the value"),
        (_said(ONE, {"name": "two", "raises": ["KeyError", "LookupError"]}), "KeyError / Lookup"),
        (_said(ONE, {"name": "two", "raises": []}), "'two' gave the error"),
        (_said(ONE, TWO, code=1), "exit code 1"),
        (_said(ONE, TWO, code=-9), "exit code -9"),
        (_said(ONE, TWO, problem="timed out after 1 s"), "timed out after 1 s"),
        (_said(ONE, TWO, {"name": "one"}), "cannot be read: it has another form"),
        (_said(ONE, TWO, ONE | {"right": True}), "it has another form"),
        (_said(ONE, TWO, [1]), "it has another form"),
        (_said(ONE, TWO, {"name": 1, "value": 1}), "it has another form"),
        (_said(ONE, TWO, {"name": "two", "raises": "ValueError"}), "it has another form"),
        (_said(ONE, TWO | {"value": 1}), "it has another form"),
    ],
)
def test_everything_else_is_a_fail_with_the_reason(ran: Ran, reason: str) -> None:
    result = judge(WANTED, None, ran)
    assert result.status == "fail"
    assert reason in result.detail


def test_one_of_several_errors_is_enough_and_no_other_one() -> None:
    wanted = {"a": Expected(raises=("ArithmeticError", "ValueError"))}
    for names, status in (
        (["ValueError"], "pass"),
        (["DivisionByZero", "ArithmeticError"], "pass"),
        (["KeyError", "LookupError"], "fail"),
        ([], "fail"),
    ):
        assert judge(wanted, None, _said({"name": "a", "raises": names})).status == status
    assert judge(wanted, None, _said({"name": "a", "value": None})).status == "fail"


def test_an_error_is_not_the_value_null() -> None:
    wanted = {"a": Expected(value=None)}
    assert judge(wanted, None, _said({"name": "a", "value": None})).status == "pass"
    result = judge(wanted, None, _said({"name": "a", "raises": ["ValueError"]}))
    assert result.detail == "'a' gave the error ValueError, which is not right"


def test_a_wrong_case_never_names_the_right_value() -> None:
    result = judge({"a": Expected(value="secret word")}, None, _said({"name": "a", "value": "b"}))
    assert result.detail == "'a' gave the value \"b\", which is not right"


def test_more_than_five_reasons_are_counted_and_a_long_value_is_cut() -> None:
    wanted = {f"c{number}": Expected(value=0) for number in range(8)}
    result = judge(wanted, None, _said())
    assert result.detail.count("was not reported") == 5
    assert result.detail.endswith("(and 3 more)")
    five = judge(dict(list(wanted.items())[:5]), None, _said())
    assert five.detail.endswith("'c4' was not reported")
    long = judge({"a": Expected(value=1)}, None, _said({"name": "a", "value": "x" * 5000}))
    assert len(long.detail) < 250


def test_other_output_is_no_claim_and_does_no_harm() -> None:
    noise = "hello\n case: {}\nthe case: {}\ncase:{}\nCase: {}\n"
    ran = _said(ONE, TWO)
    assert judge(WANTED, None, Ran(0, noise + ran.text + "bye", "")).status == "pass"
    # A line separator that is not a newline does not begin a line.
    odd = "a\u2028case: 1\x0bcase: 2\x85case: 3\r"
    assert claims_of(odd) == ({}, [])


@pytest.mark.parametrize(
    "text", ["", "{", "NaN", "[Infinity]", "-Infinity", '{"a": 1, "a": 2}', "[" * 100_000, "1 2"]
)
def test_a_text_that_can_be_read_in_two_ways_is_refused(text: str) -> None:
    with pytest.raises(NotStrict):
        strict_json(text)
    _, problems = claims_of(f'case: {{"name": "a", "value": {text}}}')
    assert len(problems) == 1


def test_a_number_with_thousands_of_digits_is_a_fail_and_no_crash() -> None:
    line = 'case: {"name": "one", "value": ' + "1" * 5000 + "}"
    assert judge(WANTED, None, Ran(0, line, "")).status == "fail"


VALUES: list[Any] = [
    None,
    False,
    True,
    0,
    1,
    1.0,
    "1",
    "",
    [],
    {},
    [1],
    [1.0],
    [True],
    [1, 2],
    [2, 1],
    {"a": 1},
    {"a": True},
    {"b": 1},
    {"a": 1, "b": 1},
    {"$tuple": [1]},
]


def test_a_value_equals_only_itself_and_the_same_kind() -> None:
    for first, left in enumerate(VALUES):
        for second, right in enumerate(VALUES):
            assert same(left, right) is (first == second), (left, right)
    assert same({"a": 1, "b": [2]}, {"b": [2], "a": 1})
    assert same(0.1 + 0.2, 0.30000000000000004)
    assert not same(0.1 + 0.2, 0.3)


CHECK = """def check(outputs):
    first, second = outputs["ids"]["$tuple"]
    return [] if first != second else ["the two ids are equal"]
"""


def test_a_value_that_cannot_be_fixed_is_judged_by_the_check_of_the_task() -> None:
    wanted = {"ids": Expected(is_checked=True), "one": Expected(value=1)}

    def result(value: object, one: int = 1) -> tuple[str, str]:
        found = judge(wanted, CHECK, _said({"name": "ids", "value": value}, ONE | {"value": one}))
        return found.status, found.detail

    assert result({"$tuple": ["a", "b"]}) == ("pass", "2 case(s) gave the right value")
    assert result({"$tuple": ["a", "a"]}) == ("fail", "the two ids are equal")
    assert result(5) == (
        "fail",
        "check.py stopped at these values: TypeError: 'int' object is not subscriptable",
    )
    assert "'one' gave the value 2" in result({"$tuple": ["a", "b"]}, one=2)[1]
    raised = judge(wanted, CHECK, _said({"name": "ids", "raises": ["OSError"]}, ONE))
    assert (raised.status, "KeyError" in raised.detail) == ("fail", True)
    assert judge(wanted, CHECK, _said(ONE)).detail == "'ids' was not reported"
