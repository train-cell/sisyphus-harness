"""A full kernel has room again soon after many runs that began together."""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

import pytest
from harness_protocol.client import KernelClient, KernelError
from tests.harness_protocol.client_support import (
    kernel_binary,
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)

# So many places has a kernel whose user may have 256 open files.
MOST = 64


@pytest.fixture
def full_home() -> Iterator[tuple[Path, list[KernelClient]]]:
    home = make_home()
    prepare_tokens(home)
    small = home / "small-kernel.sh"
    small.write_text(f'#!/bin/sh\nulimit -n 256 && exec "{kernel_binary()}" "$@"\n')
    small.chmod(0o700)
    child = start_kernel(home, program=small)
    held: list[KernelClient] = []
    try:
        held.extend(KernelClient.connect(home, "system") for _ in range(MOST))
        yield home, held
    finally:
        for client in held:
            client.close()
        kill_kernel(child)
        remove_homes()


def test_a_client_waits_for_a_place_and_is_in_when_one_is_free(
    full_home: tuple[Path, list[KernelClient]],
) -> None:
    home, held = full_home
    goes = threading.Timer(0.3, held.pop().close)
    began = time.monotonic()
    goes.start()
    with KernelClient.connect(home, "system") as late:
        assert time.monotonic() - began >= 0.3
        assert late.call("kernel.ping", {})["pong"] is True


def test_without_a_free_place_it_hears_why_when_its_time_is_over_and_not_before(
    full_home: tuple[Path, list[KernelClient]],
) -> None:
    home, _held = full_home
    began = time.monotonic()
    with pytest.raises(KernelError) as caught:
        KernelClient.connect(home, "system", deadline_ms=600)
    assert caught.value.code == "ERR_TOO_MANY_CLIENTS"
    assert 0.3 < time.monotonic() - began < 3


class LateSocket(socket.socket):
    """A real socket whose reader comes late, as it does on a busy computer."""

    def recv(self, size: int, flags: int = 0) -> bytes:
        time.sleep(0.2)
        return super().recv(size, flags)


def test_a_refusal_is_not_told_as_a_lost_connection(
    full_home: tuple[Path, list[KernelClient]],
) -> None:
    """The kernel refuses and closes. Here it has done so before the client writes its first line,
    so the write breaks, and the words of the kernel are still to be read."""
    home, _held = full_home
    late = LateSocket(socket.AF_UNIX, socket.SOCK_STREAM)
    late.connect(str(home / "run" / "kernel.sock"))
    time.sleep(1)
    client = KernelClient(late)
    try:
        with pytest.raises(KernelError) as caught:
            client._make_handshake(None, 3_000)
    finally:
        client.close()
    assert caught.value.code == "ERR_TOO_MANY_CLIENTS"


def test_a_full_queue_of_the_system_is_not_told_as_no_kernel() -> None:
    """The system refuses who comes when 128 wait to be accepted, with the same word as for a
    socket that nobody has. Here the queue has one place, and it is free again a moment later."""
    home = make_home()
    prepare_tokens(home)
    (home / "run").mkdir(mode=0o700, exist_ok=True)
    place = home / "run" / "kernel.sock"
    before: list[socket.socket] = []
    # stands in: a kernel that does not come to accepting for a moment, because it is luck when
    # the real one is that far behind.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as busy:
        busy.bind(str(place))
        busy.listen(1)
        busy.settimeout(5)
        # Linux keeps whoever waits without a limit until there is room, so nobody here waits.
        with pytest.raises((ConnectionRefusedError, BlockingIOError)):
            while True:
                before.append(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM))
                before[-1].setblocking(False)
                before[-1].connect(str(place))
        waited: list[socket.socket] = []

        def goes_on() -> None:
            time.sleep(0.05)
            with suppress(TimeoutError):
                while len(waited) < len(before):
                    waited.append(busy.accept()[0])

        works = threading.Thread(target=goes_on)
        works.start()
        try:
            # It is in, and hears nothing more from this one.
            with pytest.raises(KernelError) as caught:
                KernelClient.connect(home, "system", deadline_ms=1_500)
        finally:
            works.join()
            for one in (*before, *waited):
                one.close()
            remove_homes()
    assert caught.value.code == "ERR_DEADLINE"


def test_a_socket_that_nobody_has_any_more_is_told_long_before_the_time_is_over() -> None:
    home = make_home()
    prepare_tokens(home)
    (home / "run").mkdir(mode=0o700, exist_ok=True)
    # A killed kernel leaves its socket behind like this.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as gone:
        gone.bind(str(home / "run" / "kernel.sock"))
    began = time.monotonic()
    try:
        with pytest.raises(KernelError) as caught:
            KernelClient.connect(home, "system", deadline_ms=30_000)
    finally:
        remove_homes()
    assert caught.value.code == "ERR_KERNEL_NOT_RUNNING"
    assert time.monotonic() - began < 5
