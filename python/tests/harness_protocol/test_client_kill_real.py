"""The proof of the repeat rule against the real kernel, in Python. Several clients write commands
with command IDs from threads while the kernel is killed with SIGKILL at random and started again
on the same home. A kill is made only when a call is open, so every counted kill hits work. When
the kills are done, the writers finish the commands they have open. Then there is one effect per
command, and a repeat of any command gets the answer it got the first time. This is the same
proof as packages/protocol/test/client/kill-proof-real.test.ts."""

from __future__ import annotations

import random
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_protocol.client import JsonObject, KernelClient, KernelError
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)

CLIENTS = 4
KILLS_REQUIRED = 20
KILLS_TARGET = 24
CALL_DEADLINE_MS = 30_000


@pytest.fixture
def home() -> Iterator[Path]:
    path = make_home()
    prepare_tokens(path)
    try:
        yield path
    finally:
        remove_homes()


def _text(answer: JsonObject, key: str) -> str:
    value = answer[key]
    assert isinstance(value, str), key
    return value


def _rows(answer: JsonObject) -> list[JsonObject]:
    items = answer["items"]
    assert isinstance(items, list)
    return [row for row in items if isinstance(row, dict)]


def _source(command_id: str) -> str:
    return f"https://example.com/kill/{command_id}"


def test_one_effect_per_command_and_the_same_answer_for_every_repeat_after_20_kills(
    home: Path,
) -> None:
    child = start_kernel(home)
    reader = KernelClient.connect(home, "system")
    writers = [KernelClient.connect(home, "system") for _ in range(CLIENTS)]
    lock = threading.Lock()
    stopping = threading.Event()
    open_calls = 0
    issued: list[str] = []
    answers: dict[str, JsonObject] = {}
    errors: list[KernelError] = []

    def write(client: KernelClient, index: int) -> None:
        nonlocal open_calls
        n = 0
        while not stopping.is_set():
            command_id = f"kill-{index}-{n}"
            n += 1
            with lock:
                issued.append(command_id)
                open_calls += 1
            try:
                answer = client.call(
                    "ideas.add",
                    {
                        "command_id": command_id,
                        "source_url": _source(command_id),
                        "summary": command_id,
                    },
                    deadline_ms=CALL_DEADLINE_MS,
                )
            except KernelError as failure:
                with lock:
                    errors.append(failure)
                return
            finally:
                with lock:
                    open_calls -= 1
            with lock:
                answers[command_id] = answer

    threads = [
        threading.Thread(target=write, args=(client, index), daemon=True)
        for index, client in enumerate(writers)
    ]
    for thread in threads:
        thread.start()

    kills = 0
    try:
        while kills < KILLS_TARGET and not errors:
            time.sleep(random.uniform(0.02, 0.12))
            with lock:
                busy = open_calls > 0
            # A kill that finds no open call would not test the repeat rule, so the killer waits.
            if not busy:
                continue
            kill_kernel(child)
            kills += 1
            child = start_kernel(home)
    finally:
        stopping.set()
        for thread in threads:
            thread.join(timeout=CALL_DEADLINE_MS / 1000)
        for client in writers:
            client.close()

    try:
        assert errors == []
        assert kills >= KILLS_REQUIRED
        assert len(answers) == len(issued)

        summaries: list[str] = []
        cursor: str | None = None
        while True:
            params: JsonObject = {"limit": 200}
            if cursor is not None:
                params["cursor"] = cursor
            page = reader.call("ideas.list", params)
            summaries.extend(_text(row, "summary") for row in _rows(page))
            next_cursor = page["next_cursor"]
            if next_cursor is None:
                break
            assert isinstance(next_cursor, str)
            cursor = next_cursor
        ours = [summary for summary in summaries if summary.startswith("kill-")]
        assert len(ours) == len(issued)
        assert len(set(ours)) == len(ours)

        for command_id in issued:
            repeat = reader.call(
                "ideas.add",
                {
                    "command_id": command_id,
                    "source_url": _source(command_id),
                    "summary": command_id,
                },
            )
            assert repeat == answers[command_id]
    finally:
        reader.close()
        kill_kernel(child)
