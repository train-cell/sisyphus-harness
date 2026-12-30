"""Helpers for the Python kernel client tests: a scripted fake kernel and the real kernel in a
temporary home.  The fake answers the way its script says, so that bad lines, late answers and
lost connections can be tested without the binary. The scripts are the same as in
packages/protocol/test/client/support/fake-kernel.ts, and the shared case file is read by both
test suites."""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from collections import Counter
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import Final

from tests.harness_protocol.client_samples import sample

REPO_ROOT: Final[Path] = Path(__file__).resolve().parents[3]
CASE_FILE: Final[Path] = REPO_ROOT / "packages/protocol/test/client/cases.json"
FOUR_MIB: Final[int] = 4 << 20
BLOB_TEXT_BYTES: Final[int] = 5 << 20
RUN_TOKEN: Final[re.Pattern[str]] = re.compile(r"v1\.[0-9a-f]+\.[0-9a-f]{64}")
SCRIPTS: Final[tuple[str, ...]] = (
    "stale_lease",
    "needs_review",
    "plain",
    "half_line",
    "garbage",
    "two_answers",
    "unknown_id",
    "slow_first",
    "too_large",
    "bad_answer",
    "drop_write",
    "drop_once_write",
    "drop_shutdown",
    "reply_too_large",
    "silent",
    "notify",
)

_made: list[Path] = []


def kernel_binary() -> Path:
    """The binary that scripts/check.sh builds into this worktree's own target folder."""
    named = os.environ.get("HARNESS_KERNEL_BIN")
    path = Path(named) if named else REPO_ROOT / ".cache/target/debug/harness-kernel"
    if not path.exists():
        raise RuntimeError(
            "the kernel binary is missing; build it with scripts/check.sh --only build-rust"
        )
    return path


def make_home(long: bool = False) -> Path:
    """A fresh app home. A short name keeps the socket path below the 103 bytes that the system
    allows."""
    base = Path(tempfile.mkdtemp(prefix="hk-"))
    _made.append(base)
    home = base / ("x" * 110) if long else base / "home"
    home.mkdir(mode=0o700, parents=True)
    return home


def quiet_computer(home: Path) -> Path:
    """This computer while nothing else works on it, in the files that Linux has, beside a home. It
    stands in for the load of the moment, which is outside of us: with other checks beside this one
    the kernel rightly lets background work wait, and no test could ask for any. The kernel reads it
    with its own code. A test of the load itself names another folder in HARNESS_SENSORS."""
    folder = home.with_name(f"{home.name}-machine")
    (folder / "proc").mkdir(parents=True, exist_ok=True)
    (folder / "sys/class/power_supply").mkdir(parents=True, exist_ok=True)
    memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // 1024
    text = f"MemTotal: {memory} kB\nMemAvailable: {memory // 2} kB\n"
    (folder / "proc/meminfo").write_text(text, encoding="utf-8")
    (folder / "proc/loadavg").write_text("0.00 0.05 0.01 1/500 12345\n", encoding="utf-8")
    return folder


def remove_homes() -> None:
    """Removes every home that this process made."""
    while _made:
        shutil.rmtree(_made.pop(), ignore_errors=True)


def prepare_tokens(home: Path) -> None:
    """Writes owner and system token files with mode 0600, as the kernel does."""
    (home / "run").mkdir(mode=0o700, parents=True, exist_ok=True)
    for name in ("owner.token", "system.token"):
        path = home / "run" / name
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(f"{secrets.token_hex(32)}\n")
        path.chmod(0o600)


def accepts(socket_path: Path) -> bool:
    """True when the socket accepts a connection. It sends nothing, so the kernel's reply counter
    does not move."""
    probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        probe.connect(str(socket_path))
    except OSError:
        return False
    finally:
        probe.close()
    return True


def keep_secrets(home: Path) -> None:
    """From its next start on the kernel of this home has a vault on the disk, as a release build.
    Without it a debug build forgets its keys, and with them the yes of the owner, at each start."""
    passphrase = passphrase_of(home)
    passphrase.touch(mode=0o600)
    passphrase.write_text("μόνο για δοκιμή, 24 letters", encoding="utf-8")


def passphrase_of(home: Path) -> Path:
    return home.with_name(f"{home.name}-machine") / "passphrase"


@cache
def sealed_kernel() -> Path:
    """The kernel in a small checkout whose Ring 0 is sealed, as only the owner may seal a real one.
    There, and nowhere else, the owner can turn automatic changes on. The checkout is the one of
    the Rust tests (crates/harness-guards/tests/common/checkout.rs), and it goes with this program.
    """
    folder = tempfile.TemporaryDirectory(prefix="hk-sealed-")
    atexit.register(folder.cleanup)
    root = Path(folder.name).resolve()
    sealed = {
        "Cargo.lock": b"version = 4\n",
        "crates/harness-kernel/src/main.rs": b"fn main() {}\n",
        "policy/ring0.toml": (REPO_ROOT / "policy/ring0.toml").read_bytes(),
    }
    lines = [f"{hashlib.sha256(text).hexdigest()}  {name}\n" for name, text in sealed.items()]
    for name, text in {**sealed, "policy/RING0.sha256": "".join(lines).encode()}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(text)
    program = root / "target/debug/harness-kernel"
    program.parent.mkdir(parents=True)
    # A second name of the same file is no new program for macOS, which looks through each new one
    # before its first start. The temporary folder can lie on another disk, where only a copy works.
    try:
        os.link(kernel_binary(), program)
    except OSError:
        shutil.copy2(kernel_binary(), program)
    return program


def start_kernel(
    home: Path, fault: str | None = None, program: Path | None = None
) -> subprocess.Popen[bytes]:
    """Starts the kernel and waits until its socket accepts connections. `fault` is a HARNESS_FAULT
    value, and `program` is another copy of the kernel than the one of this checkout.

    The kernel runs with `--stop-when-stdin-closes`, and its standard input is a pipe that this
    program holds (the returned process owns it). The kernel stops when the pipe closes, which
    happens when this program exits however it dies, so no kernel outlives the test program.

    What the kernel says goes into a file beside its home, so a start that fails tells why.
    """
    env = {"HARNESS_SENSORS": str(quiet_computer(home))} | os.environ
    env.pop("HARNESS_FAULT", None)
    if fault is not None:
        env["HARNESS_FAULT"] = fault
    passphrase = passphrase_of(home)
    vault = ["--secret-store", "vault", "--vault-passphrase-file", str(passphrase)]
    said = home.with_name(f"{home.name}-said")
    with said.open("wb") as mouth:
        child = subprocess.Popen(
            [
                *(str(program or kernel_binary()), "--app-home", str(home)),
                "--stop-when-stdin-closes",
                *(vault if passphrase.exists() else ()),
            ],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=mouth,
        )
    socket_path = home / "run" / "kernel.sock"
    # Only a test that fails waits this long: other full checks can make this computer many times
    # slower.
    deadline = time.monotonic() + 120
    while True:
        if child.poll() is not None:
            why = said.read_text(encoding="utf-8", errors="replace")[-1_000:]
            raise RuntimeError(f"the kernel stopped at start with code {child.returncode}: {why}")
        if socket_path.exists() and accepts(socket_path):
            return child
        if time.monotonic() > deadline:
            child.kill()
            child.wait()
            raise RuntimeError("the kernel did not open its socket within two minutes")
        time.sleep(0.025)


def kill_kernel(child: subprocess.Popen[bytes]) -> None:
    """Kills the kernel with SIGKILL, as a crash would, and waits until it is gone."""
    if child.poll() is None:
        child.kill()
    child.wait()


def _read_lines(sock: socket.socket, count: int) -> list[bytes]:
    buffered = b""
    lines: list[bytes] = []
    while len(lines) < count:
        chunk = sock.recv(65536)
        if not chunk:
            raise ConnectionError("the kernel closed the socket")
        buffered += chunk
        while b"\n" in buffered and len(lines) < count:
            line, buffered = buffered.split(b"\n", 1)
            lines.append(line)
    return lines


def system_call(home: Path, method: str, params: dict[str, object]) -> dict[str, object]:
    """One call with the system token, outside the client under test. For setup only."""
    token = (home / "run" / "system.token").read_text(encoding="utf-8").strip()
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(5)
    try:
        sock.connect(str(home / "run" / "kernel.sock"))
        handshake = {
            "jsonrpc": "2.0",
            "id": "setup-hs",
            "method": "kernel.handshake",
            "params": {
                "protocol": {"major": 1, "minor": 0},
                "client_name": "test-setup",
                "client_version": "0.1.0",
                "capabilities": ["kernel", "ledger"],
                "session_token": token,
            },
        }
        sock.sendall((json.dumps(handshake) + "\n").encode("utf-8"))
        _read_lines(sock, 1)
        request = {"jsonrpc": "2.0", "id": "setup-1", "method": method, "params": params}
        sock.sendall((json.dumps(request, ensure_ascii=False) + "\n").encode("utf-8"))
        answer = _read_lines(sock, 1)[0]
    finally:
        sock.close()
    loaded: dict[str, object] = json.loads(answer)
    return loaded


def _line(value: dict[str, object]) -> bytes:
    return (json.dumps(value, ensure_ascii=False) + "\n").encode("utf-8")


def reply_line(request_id: object, result: object) -> bytes:
    """The line of an answer with a result."""
    return _line({"jsonrpc": "2.0", "id": request_id, "result": result})


def _failure(
    request_id: object, rpc_code: int, data_code: str, details: dict[str, object] | None = None
) -> bytes:
    error: dict[str, object] = {
        "code": rpc_code,
        "message": "fake failure",
        "data": {"code": data_code, "retry": "never", "details": details or {}},
    }
    return _line({"jsonrpc": "2.0", "id": request_id, "error": error})


def _big_answer() -> bytes:
    """The full reply that a reply too large is kept as. Its digest is what the failure names."""
    event = {
        "schema_version": "1.0.0",
        "run_id": "run-big",
        "session_id": "sess-7",
        "run_seq": 1,
        "ts_utc": "2026-12-23T10:00:00Z",
        "event_type": "status",
        "payload": {"text": "x" * BLOB_TEXT_BYTES},
    }
    return reply_line(
        "blob", {"run_id": "run-big", "events": [event], "last_seq": 1, "head_seq": 1}
    )


# stands in: a kernel that is broken or falls silent in the middle of an answer. The real one cannot
# be made to do that; what the client does with a real one is in test_client_real.py.
class FakeKernel:
    """A scripted socket at `<home>/run/kernel.sock`.

    The owner token file must already exist there."""

    def __init__(self, home: Path, script: str) -> None:
        if script not in SCRIPTS:
            raise ValueError(f"unknown fake script {script}")
        self.script = script
        self.seen: Counter[str] = Counter()
        self.refusal = "ERR_UNAUTHENTICATED"
        self.protocol: dict[str, object] = {"major": 1, "minor": 0}
        # The command ID of the ideas.add that drop_once_write lost: its retry must carry it.
        self.lost_command_id: object = None
        self._owner = (home / "run" / "owner.token").read_text(encoding="utf-8").strip()
        self._blob = _big_answer()
        self._blob_digest = hashlib.sha256(self._blob).hexdigest()
        self._slow_used = False
        self._held_id: object | None = None
        self._lock = threading.Lock()
        self._conns: set[socket.socket] = set()
        self._path = home / "run" / "kernel.sock"
        self._server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._server.bind(str(self._path))
        self._server.listen(64)
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()

    def _accept(self) -> None:
        while True:
            try:
                conn, _ = self._server.accept()
            except OSError:
                return
            with self._lock:
                self._conns.add(conn)
            threading.Thread(target=self._serve, args=(conn,), daemon=True).start()

    def _serve(self, conn: socket.socket) -> None:
        pending = b""
        handshaken = False
        try:
            while True:
                chunk = conn.recv(65536)
                if not chunk:
                    return
                pending += chunk
                while b"\n" in pending:
                    raw, pending = pending.split(b"\n", 1)
                    request: dict[str, object] = json.loads(raw)
                    if not handshaken:
                        handshaken = True
                        if not self._handshake(conn, request):
                            return
                        continue
                    self._dispatch(conn, request)
        except OSError:
            return
        finally:
            with self._lock:
                self._conns.discard(conn)
            conn.close()

    def _handshake(self, conn: socket.socket, request: dict[str, object]) -> bool:
        params = request.get("params")
        token = params.get("session_token") if isinstance(params, dict) else None
        if token is not None and token != self._owner and RUN_TOKEN.fullmatch(str(token)) is None:
            conn.sendall(_failure(request["id"], -32001, self.refusal))
            return False
        conn.sendall(
            reply_line(
                request["id"],
                {
                    "protocol": self.protocol,
                    "server_version": "0.1.0",
                    "capabilities": ["kernel", "run", "store"],
                    "instance_id": "fake-kernel-1",
                },
            )
        )
        return True

    def _dispatch(self, conn: socket.socket, request: dict[str, object]) -> None:
        method = str(request.get("method"))
        with self._lock:
            count = self.seen[method]
            self.seen[method] = count + 1
        self._answer(conn, request, method, count)

    def _answer(
        self, conn: socket.socket, request: dict[str, object], method: str, count: int
    ) -> None:
        request_id = request["id"]
        ping = method == "kernel.ping"
        script = self.script
        if script == "silent":
            return
        if script == "notify":
            conn.sendall(_line({"jsonrpc": "2.0", "method": "kernel.keepalive", "params": {}}))
            conn.sendall(
                _line(
                    {
                        "jsonrpc": "2.0",
                        "method": "run.event",
                        "params": {"run_id": "run-n", "run_seq": 1},
                    }
                )
            )
        elif script == "needs_review":
            # A store write that the kernel cannot explain answers with the review code.
            if method == "store.put_blob":
                conn.sendall(_failure(request_id, -32005, "ERR_NEEDS_REVIEW"))
                return
        elif script == "half_line":
            conn.sendall(b'{"jsonrpc":"2.0","id":"')
            conn.shutdown(socket.SHUT_WR)
            return
        elif script == "garbage":
            conn.sendall(b"this is not json\n")
            return
        elif script == "drop_write":
            if method in ("run.submit", "ideas.add"):
                conn.shutdown(socket.SHUT_RDWR)
                return
        elif script == "drop_once_write":
            # The first ideas.add is lost on the wire. Its retry is answered only with the same ID.
            if method == "ideas.add":
                command_id = _command_id(request)
                if count == 0:
                    self.lost_command_id = command_id
                    conn.shutdown(socket.SHUT_RDWR)
                    return
                if command_id != self.lost_command_id:
                    conn.sendall(_failure(request_id, -32602, "ERR_TEST_OTHER_COMMAND"))
                    return
                conn.sendall(reply_line(request_id, sample({"t": "contract", "name": "IdeaCard"})))
                return
        elif script == "drop_shutdown":
            if method == "kernel.shutdown":
                conn.shutdown(socket.SHUT_RDWR)
                return
        elif script == "too_large":
            if ping:
                padding = "x" * FOUR_MIB
                conn.sendall(
                    (
                        f'{{"jsonrpc":"2.0","id":"{request_id}","result":{{"pong":"{padding}"}}}}\n'
                    ).encode()
                )
                return
        elif script == "bad_answer":
            if ping:
                conn.sendall(reply_line(request_id, {"pong": "yes"}))
                return
        elif script == "two_answers":
            # The first ping is answered twice once the second is on the wire,
            # so both calls are open at that point.
            if ping:
                if count == 0:
                    self._held_id = request_id
                elif self._held_id is not None:
                    line = reply_line(self._held_id, {"pong": True})
                    conn.sendall(line + line)
                    self._held_id = None
                return
        elif script == "stale_lease":
            conn.sendall(_failure(None, -32002, "ERR_STALE_LEASE"))
            conn.shutdown(socket.SHUT_RDWR)
            return
        elif script == "unknown_id":
            if ping and count == 0:
                conn.sendall(reply_line("never-sent", {"pong": True}))
                conn.sendall(reply_line(request_id, {"pong": True}))
                return
        elif script == "slow_first":
            if ping and not self._slow_used:
                self._slow_used = True
                threading.Timer(
                    0.8, self._late, args=(conn, reply_line(request_id, {"pong": True}))
                ).start()
                return
        elif script == "reply_too_large":
            if method == "run.events":
                details = {"sha256": self._blob_digest, "size": len(self._blob)}
                conn.sendall(_failure(request_id, -32004, "ERR_REPLY_TOO_LARGE", details))
                return
            if method == "store.get_blob":
                self._get_blob(conn, request_id, request.get("params"))
                return
        _answer_plain(conn, request_id, method)

    def _get_blob(self, conn: socket.socket, request_id: object, params: object) -> None:
        if not isinstance(params, dict) or params.get("sha256") != self._blob_digest:
            conn.sendall(_failure(request_id, -32003, "ERR_NOT_FOUND"))
            return
        offset = int(str(params["offset"]))
        length = int(str(params["length"]))
        chunk = self._blob[offset : offset + length]
        result = {
            "sha256": self._blob_digest,
            "project_id": str(params.get("project_id")),
            "total": len(self._blob),
            "offset": offset,
            "length": len(chunk),
            "data_hex": chunk.hex(),
        }
        conn.sendall(reply_line(request_id, result))

    def _late(self, conn: socket.socket, line: bytes) -> None:
        try:
            conn.sendall(line)
        except OSError:
            return

    def close(self) -> None:
        """Stops the fake and destroys its connections."""
        with self._lock:
            conns = list(self._conns)
        for conn in conns:
            try:
                conn.shutdown(socket.SHUT_RDWR)
            except OSError:
                # intentionally ignored: the peer already closed this connection
                continue
        self._server.close()
        self._path.unlink(missing_ok=True)


def _command_id(request: dict[str, object]) -> object:
    params = request.get("params")
    return params.get("command_id") if isinstance(params, dict) else None


def _answer_plain(conn: socket.socket, request_id: object, method: str) -> None:
    if method == "kernel.ping":
        conn.sendall(reply_line(request_id, {"pong": True}))
    elif method == "store.put_blob":
        conn.sendall(reply_line(request_id, {"sha256": "0" * 64, "bytes": 0}))
    else:
        conn.sendall(_failure(request_id, -32601, "ERR_UNKNOWN_METHOD"))


def wait_until(predicate: Callable[[], bool], seconds: float) -> bool:
    """Polls until the predicate holds or the time is up."""
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()
