"""Every example in the schemas folder: the validator accepts the good ones and refuses the bad ones
with the exact code and JSON pointer (ADR 0001). A good value also survives decode and encode
unchanged."""

from __future__ import annotations

from pathlib import Path

from harness_protocol.canonical import canonical_json
from harness_protocol.decode import decode_named, encode_named
from harness_protocol.errors import ContractError
from harness_protocol.validate import validate
from tests.harness_protocol.protocol_fixtures import example_value, load_example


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


def test_good_values_round_trip(example_files: list[Path]) -> None:
    """Every good example is valid and decodes, encodes and canonicalises back to itself."""
    checked = 0
    for path in example_files:
        if path.parent.name != "good":
            continue
        data = load_example(path)
        name = str(data["type"])
        value = example_value(data)
        refused = validate(name, value)
        assert refused is None, f"{path.name}: refused with {refused}"
        typed = decode_named(name, value)
        assert canonical_json(encode_named(name, typed)) == canonical_json(value), path.name
        checked += 1
    assert checked, "there is no good example to round trip"
