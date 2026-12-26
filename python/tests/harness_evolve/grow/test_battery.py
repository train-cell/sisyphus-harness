"""The negative cases of a grown pack (plan §10.7, §11.5 G1 "ten meaningful negative tests"): what
counts as another mistake, and the cases of ours that a program of a model is asked as well."""

from __future__ import annotations

import json
from typing import Any

import pytest
from harness_evolve.grow import battery
from harness_evolve.grow.battery import inputs_of, kind_of, kinds_in, ours_for
from tests.harness_evolve.grow.grow_support import (
    CAPABILITY,
    MOST,
    NEGATIVE,
    POSITIVE,
    TOOLS,
    Json,
    asks,
)

TWO: list[Json] = [
    *TOOLS,
    {
        "name": "sum_all",
        "description": "Adds numbers. Προσθέτει αριθμούς.",
        "input_schema": {
            "type": "object",
            "properties": {
                "numbers": {
                    "type": "array",
                    "items": {"type": "number", "minimum": -10, "maximum": 10},
                    "maxItems": 3,
                },
                "round": {"type": "boolean"},
                "unit": {"type": "string", "enum": ["€", "km"]},
            },
            "required": ["numbers"],
            "additionalProperties": False,
        },
        "reads_only": True,
    },
]
SUM = {"tool": "sum_all", "args": {"numbers": [1, 2.5], "unit": "km"}}


def cases(rows: Any, says: str) -> list[Json]:
    return [{"case_id": name, "input": given, says: what} for name, given, what in rows]


def summed(**args: Any) -> Json:
    return {"tool": "sum_all", "args": {"numbers": [1], **args}}


@pytest.mark.parametrize(
    ("given", "kind"),
    [
        (7, "ERR_SHAPE"),
        (None, "ERR_SHAPE"),
        ([asks("a")], "ERR_SHAPE"),
        ({**asks("a"), "more": 1}, "ERR_FIELD"),
        ({"args": {"text": "a"}}, "ERR_TOOL"),
        ({"tool": ["count_lines"], "args": {}}, "ERR_TOOL"),
        ({"tool": "Count_lines", "args": {"text": "a"}}, "ERR_TOOL"),
        ({"tool": CAPABILITY}, "ERR_ARGS"),
        ({"tool": CAPABILITY, "args": [1]}, "ERR_ARGS"),
        (asks("a", more=1), "ERR_FIELD"),
        ({"tool": CAPABILITY, "args": {}}, "ERR_ARG_TYPE missing"),
        (asks(5), "ERR_ARG_TYPE"),
        # In JSON true is no number, and 1.5 is no whole one.
        (asks("a", limit=True), "ERR_ARG_TYPE"),
        (asks("a", limit=1.5), "ERR_ARG_TYPE"),
        (asks("a" * (MOST + 1)), "ERR_TOO_LONG"),
        (asks("a", limit=0), "ERR_RANGE"),
        (summed(numbers=[1, 1, 1, 1]), "ERR_TOO_MANY"),
        (summed(numbers=[1, "1"]), "ERR_ARG_TYPE"),
        (summed(numbers=[11]), "ERR_RANGE"),
        (summed(unit="mile"), "ERR_RANGE"),
        (summed(round=1), "ERR_ARG_TYPE"),
        # What fits its schema is wrong only for the program.
        (asks(""), ""),
        (asks("α" * MOST, limit=100), ""),
        (summed(round=False, unit="€"), ""),
    ],
)
def test_the_schemas_say_what_is_wrong_with_an_input(given: Any, kind: str) -> None:
    assert kind_of(given, TWO) == kind


def test_the_same_mistake_ten_times_is_one_kind() -> None:
    many = cases([(f"n-{n}", asks(n), "ERR_ARG_TYPE") for n in range(10)], "refuse")
    assert len(inputs_of(many)) == 10
    assert kinds_in(many, TOOLS) == {"ERR_ARG_TYPE"}
    # Another code on the same mistake is no other mistake, and a value that fits has its own code.
    many[0]["refuse"] = "ERR_OTHER"
    assert kinds_in(many, TOOLS) == {"ERR_ARG_TYPE"}
    fits = cases([("a", asks(""), "ERR_EMPTY"), ("b", asks("x"), "ERR_ODD")], "refuse")
    assert kinds_in(fits, TOOLS) == {"ERR_EMPTY", "ERR_ODD"}
    assert len(kinds_in(cases(NEGATIVE, "refuse"), TOOLS)) == 8


def test_the_same_input_in_another_order_is_the_same_case() -> None:
    twice = cases([("a", {"tool": "x", "args": 1}, "E"), ("b", {"args": 1, "tool": "x"}, "E")], "e")
    assert len(inputs_of(twice)) == 1


def test_each_case_of_ours_is_a_right_input_with_one_mistake() -> None:
    positive = [*cases(POSITIVE, "answer"), {"case_id": "s", "input": SUM, "answer": {"sum": 3.5}}]
    ours = ours_for(TWO, positive)
    assert len(inputs_of(ours)) == len(ours) == len({one["case_id"] for one in ours})
    for one in ours:
        assert one["case_id"].startswith(battery.OURS) and len(one["case_id"]) <= 64
        # The schemas and the code that the case waits for say the same.
        assert kind_of(one["input"], TWO).split()[0] == one["refuse"], one
    named = {one["case_id"].split("-", 2)[2] for one in ours}
    assert named >= {
        *("no-object", "a-list", "unknown-member", "no-tool", "no-args", "args-as-text"),
        *("unknown-argument", "other-tool", "a-word-of-the-language", "look-alike"),
        *("count_lines-text-missing", "count_lines-text-null", "count_lines-text-other-type"),
        *(
            "count_lines-text-too-long",
            "count_lines-limit-too-small",
            "count_lines-limit-too-large",
        ),
        *("sum_all-numbers-missing", "sum_all-numbers-too-many", "sum_all-numbers-wrong-item"),
        *("sum_all-round-null", "sum_all-round-other-type", "sum_all-unit-not-in-the-list"),
    }
    # An argument that nobody has to give is never missing.
    assert "count_lines-limit-missing" not in named


def test_the_name_that_looks_the_same_is_another_name() -> None:
    [same] = [
        one for one in ours_for(TOOLS, cases(POSITIVE, "answer")) if "alike" in one["case_id"]
    ]
    name = same["input"]["tool"]
    assert name != CAPABILITY and len(name) == len(CAPABILITY)
    assert not name.isascii()
    assert "look" in same["case_id"] and same["refuse"] == "ERR_TOOL"


def test_every_code_of_the_template_is_one_that_the_model_is_told() -> None:
    from harness_evolve.grow.plugin import TEMPLATE

    told = json.loads((TEMPLATE / "cases.json").read_text())["negative"]
    codes = {one["refuse"] for one in told}
    # The template can write a file, and a grown pack cannot: its paths have no case here.
    assert {code for code in codes if "PATH" not in code} <= set(battery.CODES), codes
