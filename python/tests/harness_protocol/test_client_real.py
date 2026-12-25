"""The Python kernel client against the real kernel binary, for the wire behavior only the real
kernel shows."""

from __future__ import annotations

import json
import threading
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


def test_two_writes_without_a_command_are_two_things_and_with_one_the_same(
    kernel_home: Path,
) -> None:
    idea: JsonObject = {"source_url": "https://example.com/x", "summary": "μια ιδέα"}
    with KernelClient.connect(kernel_home, "owner") as client:
        ids = [client.call("ideas.add", idea)["idea_id"] for _ in range(2)]
        assert len(set(ids)) == 2
        named: JsonObject = {**idea, "command_id": "cmd-same"}
        assert len({client.call("ideas.add", named)["idea_id"] for _ in range(2)}) == 1


def test_a_closed_client_leaves_no_thread_behind(kernel_home: Path) -> None:
    """The close wakes the thread that reads. When the program ends in the same moment, Python 3.12
    can crash on such a thread: one of 3,000 programs that connected and ended died of it."""
    clients = [KernelClient.connect(kernel_home, "owner") for _ in range(50)]
    assert _readers() == 50
    left = []
    for client in clients:
        client.close()
        left.append(_readers())
    assert left == list(range(49, -1, -1))


def _readers() -> int:
    return sum(thread.name == "kernel-reader" for thread in threading.enumerate())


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


def test_reads_an_answer_too_large_for_one_line_back_from_its_blob(kernel_home: Path) -> None:
    with KernelClient.connect(kernel_home, "system") as client:
        texts = ["α" * 1_200_000, "β" * 1_200_000]
        for start, text in enumerate(texts, start=1):
            span: JsonObject = {
                "trace_id": "t-large",
                "name": "harness.turn",
                "start_ns": start,
                "end_ns": start + 1,
                "status": "OK",
                "attributes": {"text": text},
                "events": [],
            }
            client.call("ledger.write_span", span)
        with pytest.raises(KernelError) as caught:
            client.call("ledger.query_trace", {"trace_id": "t-large"})
        assert caught.value.code == "ERR_REPLY_TOO_LARGE"
        spans = client.call(
            "ledger.query_trace", {"trace_id": "t-large"}, resolve_large_answer_project="home"
        )
        assert [span["attributes"]["text"] for span in spans] == texts
