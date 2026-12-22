"""Every example in the schemas folder: the validator accepts the good ones and refuses the bad ones
with the exact code and JSON pointer (ADR 0001). A good value also survives decode and encode
unchanged."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_protocol.canonical import canonical_json
from harness_protocol.decode import decode_named, encode_named
from harness_protocol.errors import ContractError
from harness_protocol.validate import validate

from .protocol_fixtures import example_value, load_example


def test_examples_exist(example_files: list[Path]) -> None:
    assert example_files


def test_every_example_has_the_expected_outcome(example_files: list[Path]) -> None:
    failures: list[str] = []
    for path in example_files:
        data = load_example(path)
        kind = path.parent.name
        name = str(data["type"])
        try:
            value = example_value(data)
            refused = validate(name, value)
            outcome = (refused.code.value, refused.path) if refused else None
        except ContractError as error:
            outcome = (error.code.value, error.path)
        if kind == "good":
            if outcome is not None:
                failures.append(f"{path.name}: refused with {outcome}")
        else:
            expect = data["expect"]
            assert isinstance(expect, dict)
            wanted = (str(expect["code"]), str(expect["path"]))
            if outcome != wanted:
                failures.append(f"{path.name}: got {outcome}, expected {wanted}")
    assert not failures, "\n".join(failures)


@pytest.mark.parametrize("good", [True, False])
def test_good_values_round_trip(example_files: list[Path], good: bool) -> None:
    kind = "good" if good else "bad"
    for path in example_files:
        if path.parent.name != kind:
            continue
        data = load_example(path)
        name = str(data["type"])
        try:
            value = example_value(data)
        except ContractError:
            continue
        if validate(name, value) is not None:
            continue
        typed = decode_named(name, value)
        assert canonical_json(encode_named(name, typed)) == canonical_json(value), path.name
