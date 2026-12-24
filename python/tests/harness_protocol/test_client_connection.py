"""The Python kernel client on a connection that the kernel does not read, or that is made again:
the deadline of a call holds in every step, and a closed client leaves no connection behind."""

from __future__ import annotations

import socket
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from harness_protocol.client import JsonObject, KernelClient, KernelError
from harness_protocol.client.common import MAX_LINE_BYTES
from harness_protocol.client.framing import encode_request
from harness_protocol.client.methods import METHODS
from tests.harness_protocol.client_support import (
    FakeKernel,
    make_home,
    prepare_tokens,
    remove_homes,
)

IDEA: JsonObject = {"source_url": "https://example.com/x", "summary": "μια ιδέα"}
RUN: JsonObject = {"run_id": "11111111-1111-4111-8111-111111111111"}


class Handshakes(FakeKernel):
    """Answers handshakes and pings, and does what a test sets for the rest."""

    def __init__(self, home: Path) -> None:
        self.connections = 0
        self.open_now = 0
        # It reads every call and answers none.
        self.is_mute = False
        self.reads = True
        # The handshake of each later connection waits this long; None: it is never answered.
        self.later_handshake_s: float | None = 0.0
        super().__init__(home, "plain")

    def _serve(self, conn: socket.socket) -> None:
        self.open_now += 1
        try:
            super()._serve(conn)
        finally:
            self.open_now -= 1

    def _handshake(self, conn: socket.socket, request: dict[str, object]) -> bool:
        self.connections += 1
        if self.connections > 1:
            if self.later_handshake_s is None:
                return True
            time.sleep(self.later_handshake_s)
        done = super()._handshake(conn, request)
        if not self.reads:
            time.sleep(3)
        return done

    def _answer(
        self, conn: socket.socket, request: dict[str, object], method: str, count: int
    ) -> None:
        if self.is_mute:
            return
        if method != "ideas.add":
            super()._answer(conn, request, method, count)
        elif self.connections == 1:
            conn.shutdown(socket.SHUT_RDWR)


def _no_connection_is_left(server: Handshakes) -> None:
    until = time.monotonic() + 2
    while server.open_now > 0 and time.monotonic() < until:
        time.sleep(0.02)
    assert server.open_now == 0


# stands in: a kernel that is mute or does not read, which ours is not
@pytest.fixture
def fake() -> Iterator[tuple[Path, Handshakes]]:
    home = make_home()
    prepare_tokens(home)
    server = Handshakes(home)
    try:
        yield home, server
    finally:
        server.close()
        remove_homes()


@pytest.mark.parametrize(
    ("method", "waits_ms"),
    [
        ("run.take_over", 30_000),
        ("run.resume", 30_000),
        ("run.close", 30_000),
        ("run.review", 10_000),
    ],
)
def test_a_call_waits_longer_than_the_kernel_for_the_end_of_an_old_command(
    fake: tuple[Path, Handshakes], monkeypatch: pytest.MonkeyPatch, method: str, waits_ms: int
) -> None:
    """The kernel waits up to 25 seconds before it answers these (docs/decisions/guards.md)."""
    assert METHODS[method].deadline_ms == waits_ms
    assert METHODS["run.finish"].deadline_ms == 30_000
    home, server = fake
    server.is_mute = True
    # stands in: half a minute, with a second and a half. The way of the call is the same.
    monkeypatch.setitem(METHODS, method, replace(METHODS[method], deadline_ms=waits_ms // 20))
    for given, most in ((None, waits_ms / 20), (200, 200)):
        with KernelClient.connect(home, "owner") as client:
            started = time.monotonic()
            with pytest.raises(KernelError) as caught:
                client.call(method, RUN, deadline_ms=given)
            waited = (time.monotonic() - started) * 1000
        assert (caught.value.code, caught.value.outcome) == ("ERR_DEADLINE", "unknown_outcome")
        assert most - 50 <= waited


def test_a_kernel_that_does_not_read_does_not_hold_a_call_past_its_deadline(
    fake: tuple[Path, Handshakes],
) -> None:
    home, server = fake
    server.reads = False
    with KernelClient.connect(home, "owner") as client:
        started = time.monotonic()
        with pytest.raises(KernelError) as caught:
            client.call("ideas.add", {**IDEA, "summary": "x" * (3 << 20)}, deadline_ms=300)
        assert time.monotonic() - started < 1.5
        assert (caught.value.code, caught.value.outcome) == ("ERR_DEADLINE", "unknown_outcome")


def test_a_reconnect_and_the_call_after_it_share_one_deadline(
    fake: tuple[Path, Handshakes],
) -> None:
    home, server = fake
    server.later_handshake_s = 0.5
    with KernelClient.connect(home, "owner") as client:
        started = time.monotonic()
        with pytest.raises(KernelError) as caught:
            client.call("ideas.add", IDEA, deadline_ms=800)
        assert time.monotonic() - started < 1.1
        assert (caught.value.code, caught.value.outcome) == ("ERR_DEADLINE", "unknown_outcome")


def test_a_call_does_not_wait_past_its_deadline_for_the_reconnect_of_another_call(
    fake: tuple[Path, Handshakes],
) -> None:
    home, server = fake
    server.later_handshake_s = None
    with KernelClient.connect(home, "owner") as client:

        def slow() -> None:
            with pytest.raises(KernelError):
                client.call("ideas.add", IDEA, deadline_ms=2500)

        other = threading.Thread(target=slow)
        other.start()
        time.sleep(0.3)
        started = time.monotonic()
        with pytest.raises(KernelError) as caught:
            client.call("kernel.ping", {}, deadline_ms=200)
        assert time.monotonic() - started < 1.0
        assert (caught.value.code, caught.value.outcome) == ("ERR_DEADLINE", "not_sent")
        other.join()


def test_a_client_that_is_closed_while_it_connects_again_leaves_no_connection(
    fake: tuple[Path, Handshakes],
) -> None:
    home, server = fake
    server.later_handshake_s = 0.5
    client = KernelClient.connect(home, "owner")
    seen: list[KernelError] = []

    def call() -> None:
        with pytest.raises(KernelError) as caught:
            client.call("ideas.add", IDEA, deadline_ms=2000)
        seen.append(caught.value)

    other = threading.Thread(target=call)
    other.start()
    time.sleep(0.25)
    client.close()
    other.join()
    assert (seen[0].code, seen[0].outcome) == ("ERR_CLOSED", "unknown_outcome")
    _no_connection_is_left(server)


def test_a_request_of_exactly_the_line_limit_is_sent_and_one_byte_more_is_refused() -> None:
    empty = len(encode_request("c1", "ideas.add", {"summary": ""})) - 1
    fits = encode_request("c1", "ideas.add", {"summary": "x" * (MAX_LINE_BYTES - empty)})
    assert len(fits) == MAX_LINE_BYTES + 1
    with pytest.raises(KernelError) as caught:
        encode_request("c1", "ideas.add", {"summary": "x" * (MAX_LINE_BYTES - empty + 1)})
    assert (caught.value.code, caught.value.outcome) == ("ERR_LINE_TOO_LARGE", "not_sent")


class StartedAgain(FakeKernel):
    """A kernel that started after the client had read the token file. `renew` runs when it sees the
    old token, before it refuses it."""

    def __init__(self, home: Path, renew: Callable[[Path, str], object]) -> None:
        self.refused = 0
        self.renew = renew
        super().__init__(home, "plain")
        self.file = home / "run" / "owner.token"
        self.file.write_text("a" * 64, encoding="utf-8")

    def _handshake(self, conn: socket.socket, request: dict[str, object]) -> bool:
        params = request["params"]
        assert isinstance(params, dict)
        if params["session_token"] != self._owner:
            self.refused += 1
            self.renew(self.file, self._owner)
        return super()._handshake(conn, request)


@pytest.fixture
def started_again() -> Iterator[Callable[[Callable[[Path, str], object]], StartedAgain]]:
    servers: list[StartedAgain] = []

    def start(renew: Callable[[Path, str], object]) -> StartedAgain:
        home = make_home()
        prepare_tokens(home)
        servers.append(StartedAgain(home, renew))
        return servers[-1]

    try:
        yield start
    finally:
        for server in servers:
            server.close()
        remove_homes()


Start = Callable[[Callable[[Path, str], object]], StartedAgain]


def test_the_token_is_read_again_when_the_file_has_a_new_one(started_again: Start) -> None:
    server = started_again(lambda file, right: file.write_text(right, encoding="utf-8"))
    client = KernelClient.connect(server.file.parent.parent, "owner")
    try:
        assert client.call("kernel.ping", {}) == {"pong": True}
    finally:
        client.close()
    assert server.refused == 1


def test_the_same_token_is_not_tried_twice(started_again: Start) -> None:
    server = started_again(lambda file, right: None)
    with pytest.raises(KernelError) as caught:
        KernelClient.connect(server.file.parent.parent, "owner")
    assert caught.value.code == "ERR_UNAUTHENTICATED"
    assert server.refused == 1


def test_another_refusal_is_not_taken_for_an_old_token(started_again: Start) -> None:
    server = started_again(lambda file, right: file.write_text(right, encoding="utf-8"))
    server.refusal = "ERR_DENIED"
    with pytest.raises(KernelError) as caught:
        KernelClient.connect(server.file.parent.parent, "owner")
    assert caught.value.code == "ERR_DENIED"
    assert server.refused == 1


def test_a_client_gives_up_when_every_new_token_is_refused(started_again: Start) -> None:
    server = started_again(
        lambda file, right: file.write_text(f"{server.refused:064x}", encoding="utf-8")
    )
    with pytest.raises(KernelError) as caught:
        KernelClient.connect(server.file.parent.parent, "owner")
    assert caught.value.code == "ERR_UNAUTHENTICATED"
    assert server.refused == 5


def test_a_kernel_of_another_major_is_refused_and_one_of_another_minor_is_not(
    fake: tuple[Path, Handshakes],
) -> None:
    home, server = fake
    server.protocol = {"major": 2, "minor": 0}
    with pytest.raises(KernelError) as caught:
        KernelClient.connect(home, "owner")
    assert (caught.value.code, caught.value.outcome) == ("ERR_PROTOCOL_VERSION", "answered")
    assert caught.value.details == {"client_major": 1, "server_major": 2}
    _no_connection_is_left(server)
    server.protocol = {"major": 1, "minor": 9}
    with KernelClient.connect(home, "owner") as client:
        assert client.call("kernel.ping", {}) == {"pong": True}


def test_a_write_without_a_command_gets_one_and_is_sent_again_with_it() -> None:
    home = make_home()
    prepare_tokens(home)
    server = FakeKernel(home, "drop_once_write")
    try:
        with KernelClient.connect(home, "owner") as client:
            client.call("ideas.add", IDEA)
        assert server.seen["ideas.add"] == 2
        assert uuid.UUID(str(server.lost_command_id)).version == 4
    finally:
        server.close()
        remove_homes()
