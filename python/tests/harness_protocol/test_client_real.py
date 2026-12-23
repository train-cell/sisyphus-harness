"""The Python kernel client against the real kernel binary, for the wire behavior only the real
kernel shows."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_protocol.client import JsonObject, KernelClient, KernelError
from tests.harness_protocol.client_support import (
    CASE_FILE,
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
    system_call,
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


def test_reports_the_instance_the_kernel_reports_at_the_handshake(kernel_home: Path) -> None:
    with KernelClient.connect(kernel_home, "owner") as client:
        assert client.instance_id.startswith("kernel-")
        assert client.server_version == "0.1.0"
        assert "run" in client.capabilities
        health = client.call("kernel.health", {})
        assert health["instance_id"] == client.instance_id


def test_a_closed_client_refuses_calls_without_sending(kernel_home: Path) -> None:
    client = KernelClient.connect(kernel_home, "owner")
    client.close()
    with pytest.raises(KernelError) as caught:
        client.call("kernel.ping", {})
    assert caught.value.code == "ERR_CLOSED"
    assert caught.value.outcome == "not_sent"


def test_reads_the_events_of_a_run_after_a_sequence_number(kernel_home: Path) -> None:
    system_call(
        kernel_home,
        "ledger.session_create",
        {
            "session_id": "sess-7",
            "surface": "tui",
            "mode": "ask",
            "model_profile": "default",
            "project_id": "proj-alpha",
        },
    )
    with KernelClient.connect(kernel_home, "owner") as client:
        template: JsonObject = json.loads(CASE_FILE.read_text(encoding="utf-8"))[
            "contract_template"
        ]
        contract: JsonObject = {**template, "run_id": "run-events"}
        submitted = client.call("run.submit", {"command_id": "cmd-events", "contract": contract})
        run = submitted["run"]
        assert isinstance(run, dict)
        assert run["run_id"] == "run-events"
        events = client.call("run.events", {"run_id": "run-events", "after_seq": 0})
        assert events == {"run_id": "run-events", "events": [], "last_seq": 0, "head_seq": 0}
