"""The two kernel refusals that a caller must act on, against the real kernel: a command ID used
with other content (ERR_COMMAND_CONFLICT) and an expected state that is not the stored one
(ERR_STALE_BASE). Both are answers, so both are typed errors, never repeated, and change nothing.
This is the same test as packages/protocol/test/client/typed-errors-real.test.ts."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_protocol.client import CommandConflictError, JsonObject, KernelClient, StaleBaseError
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)


@pytest.fixture
def kernel_home() -> Iterator[Path]:
    home = make_home()
    prepare_tokens(home)
    child = start_kernel(home)
    try:
        yield home
    finally:
        kill_kernel(child)
        remove_homes()


def _text(answer: JsonObject, key: str) -> str:
    value = answer[key]
    assert isinstance(value, str), key
    return value


def _rows(answer: JsonObject) -> list[JsonObject]:
    items = answer["items"]
    assert isinstance(items, list)
    return [row for row in items if isinstance(row, dict)]


def test_a_command_id_used_with_other_content_is_a_command_conflict_error(
    kernel_home: Path,
) -> None:
    source = "https://example.com/x"
    with KernelClient.connect(kernel_home, "system") as client:
        client.call(
            "ideas.add", {"command_id": "cmd-conflict", "source_url": source, "summary": "first"}
        )
        with pytest.raises(CommandConflictError) as caught:
            client.call(
                "ideas.add",
                {"command_id": "cmd-conflict", "source_url": source, "summary": "second"},
            )
        assert caught.value.code == "ERR_COMMAND_CONFLICT"
        assert caught.value.outcome == "answered"
        assert caught.value.retry == "never"
        listed = client.call("ideas.list", {})
        assert [_text(row, "summary") for row in _rows(listed)] == ["first"]


def test_an_expected_state_that_is_not_stored_is_a_stale_base_error(kernel_home: Path) -> None:
    with KernelClient.connect(kernel_home, "system") as client:
        idea = client.call("ideas.add", {"source_url": "https://example.com/y", "summary": "stale"})
        idea_id = _text(idea, "idea_id")
        with pytest.raises(StaleBaseError) as caught:
            client.call(
                "ideas.resolve", {"idea_id": idea_id, "to": "testing", "expected": "adopted"}
            )
        assert caught.value.code == "ERR_STALE_BASE"
        assert caught.value.outcome == "answered"
        assert caught.value.retry == "never"
        stored = [row for row in _rows(client.call("ideas.list", {})) if row["idea_id"] == idea_id]
        assert stored[0]["state"] == idea["state"]
