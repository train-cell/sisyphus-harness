"""Proves that the root conftest.py guards every Python test (plan §13): planted attempts must fail
a real pytest run. All targets are reserved addresses (RFC 5737) or `.invalid` names."""

import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]

HEAD = """
import asyncio, contextlib, os, socket, threading, urllib.request
from socket import getaddrinfo as named_lookup
import pytest

OUTSIDE = ("192.0.2.1", 9)

def tcp():
    made = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    made.settimeout(0.2)
    return made

def udp():
    return socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
"""

# Each attempt is hidden by the test, as a library would do it.
ATTEMPTS = {
    "connect": "tcp().connect(OUTSIDE)",
    "connect_ex": "tcp().connect_ex(OUTSIDE)",
    "create_connection": "socket.create_connection(OUTSIDE, timeout=0.2)",
    "sendto": "udp().sendto(b'x', OUTSIDE)",
    "sendmsg": "udp().sendmsg([b'x'], [], 0, OUTSIDE)",
    "broadcast": "udp().sendto(b'x', ('255.255.255.255', 9))",
    "ipv6": "socket.socket(socket.AF_INET6, socket.SOCK_DGRAM).sendto(b'x', ('2001:db8::1', 9))",
    "getaddrinfo": "socket.getaddrinfo('outside.invalid', 80)",
    "named_import": "named_lookup('outside.invalid', 80)",
    "false_loopback_name": "socket.getaddrinfo('127.outside.invalid', 80)",
    "gethostbyname": "socket.gethostbyname('outside.invalid')",
    "gethostbyname_ex": "socket.gethostbyname_ex('outside.invalid')",
    "gethostbyaddr": "socket.gethostbyaddr('192.0.2.1')",
    "getnameinfo": "socket.getnameinfo(OUTSIDE, 0)",
    "urllib": "urllib.request.urlopen('http://192.0.2.1:9/', timeout=0.2)",
    "asyncio": "asyncio.run(asyncio.wait_for(asyncio.open_connection(*OUTSIDE), 0.2))",
}

CLEAN = """
def test_loopback_server():
    server = socket.create_server(("127.0.0.1", 0))
    client = socket.create_connection(("localhost", server.getsockname()[1]), timeout=2)
    server.accept()[0].sendall("ναι".encode())
    assert client.recv(16).decode() == "ναι"
    client.close(); server.close()

def test_loopback_datagram():
    receiver = udp(); receiver.bind(("127.0.0.1", 0)); receiver.settimeout(2)
    udp().sendto(b"x", receiver.getsockname())
    assert receiver.recv(4) == b"x"
    connected = udp(); connected.connect(receiver.getsockname()); connected.sendmsg([b"y"])
    assert receiver.recv(4) == b"y"

def test_unix_socket(tmp_path):
    os.chdir(tmp_path)  # A Unix socket path must be short.
    server = socket.socket(socket.AF_UNIX); server.bind("s"); server.listen()
    client = socket.socket(socket.AF_UNIX); client.connect("s")
    client.close(); server.close()

def test_an_address_needs_no_lookup():
    assert socket.getaddrinfo("192.0.2.1", 9)
    assert socket.getaddrinfo(None, 9)

def test_only_the_mock_gateway():
    assert os.environ["APP_GATEWAY_MODE"] == "mock"
"""


@dataclass
class Run:
    code: int
    output: str
    outcomes: dict[str, str]


def run_planted(folder: Path, body: str) -> Run:
    shutil.copy(REPO / "conftest.py", folder / "conftest.py")
    (folder / "test_planted.py").write_text(HEAD + body, encoding="utf-8")
    results = folder / "results.json"
    done = subprocess.run(
        [
            *(sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider"),
            *(f"--rootdir={folder}", f"--basetemp={folder / 'tmp'}"),
        ],
        cwd=folder,
        env={"PATH": os.environ["PATH"], "HARNESS_PYTEST_RESULTS": str(results)},
        capture_output=True,
        text=True,
        check=False,
    )
    outcomes: dict[str, str] = json.loads(results.read_text(encoding="utf-8"))
    return Run(
        done.returncode,
        done.stdout + done.stderr,
        {name.partition("::")[2]: outcome for name, outcome in outcomes.items()},
    )


def hidden(name: str, call: str) -> str:
    return f"\ndef test_{name}():\n    with contextlib.suppress(Exception):\n        {call}\n"


def test_every_hidden_attempt_fails_its_test(tmp_path: Path) -> None:
    run = run_planted(tmp_path, "".join(hidden(name, call) for name, call in ATTEMPTS.items()))
    assert run.outcomes == {f"test_{name}": "failed" for name in ATTEMPTS}, run.output
    assert run.code == 1
    assert "ERR_EGRESS_RECORDED" in run.output
    assert "192.0.2.1:9" in run.output


def test_loopback_unix_sockets_and_the_mock_gateway_work(tmp_path: Path) -> None:
    run = run_planted(tmp_path, CLEAN)
    assert (run.code, set(run.outcomes.values())) == (0, {"passed"}), run.output


def test_the_attempt_of_one_test_is_not_blamed_on_the_next(tmp_path: Path) -> None:
    run = run_planted(tmp_path, hidden("a", ATTEMPTS["connect"]) + "\ndef test_b():\n    pass\n")
    assert run.outcomes == {"test_a": "failed", "test_b": "passed"}
    # Told once, in the failure of the test, and not again as an attempt outside every test.
    told = [line for line in run.output.splitlines() if line.startswith("ERR_EGRESS_RECORDED")]
    assert len(told) == 1, run.output


@pytest.mark.parametrize(
    "body",
    [
        "with contextlib.suppress(Exception):\n    tcp().connect(OUTSIDE)\n",
        """
@pytest.fixture(scope="module", autouse=True)
def shared():
    yield
    with contextlib.suppress(Exception):
        tcp().connect(OUTSIDE)
""",
        """
def later():
    with contextlib.suppress(Exception):
        tcp().connect(OUTSIDE)

@pytest.fixture(scope="session", autouse=True)
def threads():
    yield
    thread = threading.Thread(target=later); thread.start(); thread.join()
""",
    ],
    ids=["while-importing", "module-clean-up", "thread-after-the-tests"],
)
def test_an_attempt_outside_a_test_fails_the_run(tmp_path: Path, body: str) -> None:
    run = run_planted(tmp_path, body + "\ndef test_fine():\n    pass\n")
    assert run.outcomes == {"test_fine": "passed"}
    assert run.code == pytest.ExitCode.INTERNAL_ERROR, run.output
    assert "ERR_EGRESS_RECORDED" in run.output
