"""Every method of the table gives its answer back to the caller, whatever its JSON type is: an
object, a list, text or null."""

from __future__ import annotations

import socket
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from harness_protocol.client import JsonObject, KernelClient
from harness_protocol.client.methods import METHODS
from tests.harness_protocol.client_samples import sample
from tests.harness_protocol.client_support import (
    FakeKernel,
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    reply_line,
    start_kernel,
)

ANSWERED = [name for name, method in METHODS.items() if method.result_desc["t"] != "never"]


class Samples(FakeKernel):
    """Answers each method with a sample of its answer type."""

    def _answer(
        self, conn: socket.socket, request: dict[str, object], method: str, count: int
    ) -> None:
        conn.sendall(reply_line(request["id"], sample(METHODS[method].result_desc)))


@pytest.fixture(scope="module")
def client() -> Iterator[KernelClient]:
    home = make_home()
    prepare_tokens(home)
    server = Samples(home, "plain")
    try:
        with KernelClient.connect(home, "owner") as connected:
            yield connected
    finally:
        server.close()
        remove_homes()


@pytest.mark.parametrize("name", ANSWERED)
def test_every_method_gives_back_its_answer(client: KernelClient, name: str) -> None:
    method = METHODS[name]
    params = cast(JsonObject, sample(method.params_desc))
    assert client.call(name, params) == sample(method.result_desc)


def test_lists_text_and_null_of_the_real_kernel_are_answers() -> None:
    home: Path = make_home()
    prepare_tokens(home)
    child = start_kernel(home)
    try:
        with KernelClient.connect(home, "system") as real:
            assert real.call("ledger.get_latest_handoff", {"session_id": "sess-none"}) is None
            span = real.call(
                "ledger.write_span",
                {
                    "trace_id": "t1",
                    "name": "harness.turn",
                    "start_ns": 1,
                    "end_ns": 2,
                    "status": "OK",
                    "attributes": {},
                    "events": [],
                },
            )
            assert isinstance(span, str)
            spans = real.call("ledger.query_trace", {"trace_id": "t1"})
            assert [item["span_id"] for item in spans] == [span]
    finally:
        kill_kernel(child)
        remove_homes()
