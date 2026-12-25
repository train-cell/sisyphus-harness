"""The judge of a change of the program while it works (plan §13, H10 "Core change review"): one at
a time, and it ends with whoever waits for it. The kernel, the judge and its wall are real."""

from __future__ import annotations

import json
import socket
import subprocess
import tempfile
import time
from collections.abc import Callable, Iterator
from hashlib import sha256
from pathlib import Path

import pytest
from harness_evolve.propose import Proposal
from harness_protocol.client import KernelError
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench, small_checkout
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import kill_kernel, start_kernel


@pytest.fixture
def bench(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    checkout = small_checkout(tmp_path_factory.mktemp("judge") / "installation")
    for made in a_core_bench(checkout, tmp_path, monkeypatch):
        made.smaller_ones_fail()
        yield made


def until(what: str, is_so: Callable[[], bool]) -> None:
    end = time.monotonic() + PATIENCE_S
    while not is_so():
        assert time.monotonic() < end, f"never: {what}"
        time.sleep(0.05)


def places(home: Path) -> list[Path]:
    """The folders in which something is judged for the kernel of this home."""
    whose = sha256(str(home.resolve()).encode()).hexdigest()[:6]
    return list(Path(tempfile.gettempdir()).resolve().glob(f"hk-{whose}-*"))


def programs() -> dict[int, tuple[int, str]]:
    """Every program of this computer, with the one that has started it and its words."""
    asked = ["/bin/ps", "-Awwo", "pid=,ppid=,args="]
    listed = subprocess.run(asked, capture_output=True, text=True, errors="replace", check=True)
    rows = (line.split(None, 2) for line in listed.stdout.splitlines())
    return {int(row[0]): (int(row[1]), row[2] if len(row) > 2 else "") for row in rows}


def working_in(place: Path) -> list[int]:
    return [number for number, (_, words) in programs().items() if place.name in words]


def asks(home: Path, candidate_id: str) -> socket.socket:
    """Somebody who asks for the judge and can go away in the middle. The client of the harness
    would wait for its answer."""
    line = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    line.settimeout(PATIENCE_S)
    line.connect(str(home / "run" / "kernel.sock"))
    token = (home / "run" / "system.token").read_text(encoding="utf-8").strip()
    hello: Json = {
        "protocol": {"major": 1, "minor": 0}, "client_name": "somebody", "client_version": "0.1.0",
        "capabilities": ["kernel"], "session_token": token,
    }  # fmt: skip
    questions: list[tuple[str, Json]] = [
        ("kernel.handshake", hello),
        ("promotion.check_part", {"candidate_id": candidate_id}),
    ]
    for number, (method, params) in enumerate(questions):
        ask = {"jsonrpc": "2.0", "id": f"a-{number}", "method": method, "params": params}
        line.sendall((json.dumps(ask) + "\n").encode())
        if method == "kernel.handshake":
            assert b'"result"' in line.recv(65_536)
    return line


def at_work(bench: CoreBench) -> tuple[Path, int]:
    """The folder of the judge once it has started something in it, and the judge itself."""
    home, kernel = bench.desk.home, bench.desk.work.lab.kernel.pid
    until("the judge has begun a step", lambda: any(map(working_in, places(home))))
    [place] = places(home)
    [judge] = [
        number
        for number, (parent, words) in programs().items()
        if parent == kernel and "harness_eval.core" in words
    ]
    return place, judge


def test_one_judge_at_a_time_and_it_ends_when_nobody_waits_or_its_kernel_is_gone(
    bench: CoreBench,
) -> None:
    desk = bench.desk
    made = bench.propose()
    assert isinstance(made, Proposal), made
    wish: Json = {"candidate_id": made.candidate_id}

    somebody = asks(desk.home, made.candidate_id)
    place, judge = at_work(bench)
    with pytest.raises(KernelError, match="ERR_KIT_BUSY"):
        desk.system.call("promotion.check_part", wish)
    somebody.close()
    until("its folder is gone", lambda: not place.exists())
    assert working_in(place) == []
    assert judge not in programs()

    # The kernel is killed in the middle. The judge sees that by itself, and leaves nobody behind.
    somebody = asks(desk.home, made.candidate_id)
    place, judge = at_work(bench)
    lab = desk.work.lab
    kill_kernel(lab.kernel)
    somebody.close()
    until("the judge and all of its programs have ended",
          lambda: judge not in programs() and working_in(place) == [])  # fmt: skip
    assert place.exists(), "nobody was there who could take it away"
    lab.kernel = start_kernel(desk.home)
    assert not place.exists()
    states = {
        one["candidate"]["candidate_id"]: one["candidate"]["status"] for one in desk.candidates()
    }
    assert states[made.candidate_id] == "staged", "a judge that did not finish has said nothing"
