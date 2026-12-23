"""A store write repeated after a crash gives the first answer, against the real kernel. The kernel
answers a blob write, is killed with SIGKILL, and is started again on the same home. The same write,
sent through a new client, must get the first answer, field for field. This is the same test as
packages/protocol/test/client/store-after-crash-real.test.ts."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_protocol.client import JsonObject, KernelClient
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)

BLOB: JsonObject = {"project_id": "proj-alpha", "retention_class": "session", "data_hex": "00ff"}


@pytest.fixture
def kernel_home() -> Iterator[Path]:
    path = make_home()
    prepare_tokens(path)
    try:
        yield path
    finally:
        remove_homes()


def test_a_store_write_repeated_after_a_crash_gives_the_first_answer(kernel_home: Path) -> None:
    kernel = start_kernel(kernel_home)
    try:
        first = KernelClient.connect(kernel_home, "system")
        try:
            answer = first.call("store.put_blob", BLOB)
        finally:
            first.close()
        kill_kernel(kernel)
        kernel = start_kernel(kernel_home)
        second = KernelClient.connect(kernel_home, "system")
        try:
            repeat = second.call("store.put_blob", BLOB)
        finally:
            second.close()
        assert repeat == answer
    finally:
        kill_kernel(kernel)
