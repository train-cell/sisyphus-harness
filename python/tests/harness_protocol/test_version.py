"""The protocol version and its negotiation (plan H1)."""

from __future__ import annotations

import json

import pytest
from harness_protocol.errors import ContractError, ErrorCode
from harness_protocol.version import PROTOCOL_VERSION, ProtocolVersion, negotiate
from tests.harness_protocol.protocol_fixtures import contracts_root


def test_protocol_version_matches_the_rpc_schema() -> None:
    path = contracts_root() / "rpc.schema.json"
    if not path.is_file():
        pytest.fail(f"no {path}: schemas/ is empty or missing; the version cannot be checked")
    document = json.loads(path.read_text(encoding="utf-8"))
    major, minor, _patch = (int(part) for part in document["x-version"].split("."))
    assert (PROTOCOL_VERSION.major, PROTOCOL_VERSION.minor) == (major, minor)


def test_older_minor_is_accepted_and_the_lower_one_is_used() -> None:
    newer = ProtocolVersion(major=1, minor=3)
    older = ProtocolVersion(major=1, minor=0)
    assert negotiate(newer, older) == older
    assert negotiate(older, newer) == older


def test_other_major_is_refused() -> None:
    with pytest.raises(ContractError) as refused:
        negotiate(ProtocolVersion(major=2, minor=0), ProtocolVersion(major=1, minor=0))
    assert refused.value.code is ErrorCode.PROTOCOL_VERSION
