"""The generated pydantic models accept the good examples and refuse the bad ones (plan H2).

Depth and JSON-text errors are the reader's business, so they are not part of the model check.
"""

from __future__ import annotations

from pathlib import Path

import pydantic as pd
import pytest
from harness_protocol.contracts_generated import TYPE_ADAPTERS
from harness_protocol.decode import _with_int_numbers
from harness_protocol.errors import ContractError
from tests.harness_protocol.protocol_fixtures import example_value, load_example

READER_CODES = {"ERR_SCHEMA_DEPTH", "ERR_JSON_DEPTH"}


def _complaint(name: str, value: object) -> str | None:
    """What the generated model says about a value; None when it accepts the value."""
    try:
        TYPE_ADAPTERS[name].validate_python(value, strict=True)
    except pd.ValidationError as error:
        return str(error)
    return None


def test_models_accept_good_and_refuse_bad(example_files: list[Path]) -> None:
    problems: list[str] = []
    for path in example_files:
        data = load_example(path)
        name = str(data["type"])
        if name not in TYPE_ADAPTERS:
            continue  # an unknown type is the validator's case, not the model's
        try:
            value = _with_int_numbers(example_value(data))
        except ContractError as error:
            # The reader refused the text. Its code is checked by test_examples.py.
            assert path.parent.name == "bad", (
                f"{path.name}: the reader refused a good text: {error}"
            )
            continue
        complaint = _complaint(name, value)
        if path.parent.name == "good":
            if complaint is not None:
                problems.append(f"{path.name}: model refused a good value: {complaint}")
            continue
        expect = data["expect"]
        assert isinstance(expect, dict)
        if str(expect["code"]) in READER_CODES:
            continue  # a depth refusal belongs to the reader, not to the model
        if complaint is None:
            problems.append(f"{path.name}: model accepted a bad value")
    assert not problems, "\n".join(problems)


def test_unknown_keys_and_nulls_are_refused_by_the_model() -> None:
    digest = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    good = {"path": "a.md", "sha256": digest, "bytes": 1, "executable": False}
    TYPE_ADAPTERS["ArtifactFile"].validate_python(good, strict=True)
    with pytest.raises(pd.ValidationError):
        TYPE_ADAPTERS["ArtifactFile"].validate_python({**good, "extra": 1}, strict=True)
    with pytest.raises(pd.ValidationError):
        TYPE_ADAPTERS["ArtifactFile"].validate_python({**good, "executable": None}, strict=True)
