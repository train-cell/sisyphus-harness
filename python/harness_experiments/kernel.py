"""A kernel of its own for the registrations of one folder of results. It runs only while needed.

The address of a kernel may have 103 bytes, and a folder of results can have a long name. So the
kernel gets a short name for its home, which is taken away when the kernel has ended.
"""

from __future__ import annotations

import os
import secrets
import subprocess
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from harness_eval.arena.journal import locked
from harness_protocol.client.client import KernelClient
from harness_protocol.client.errors import KernelError

from harness_experiments.errors import ExperimentError

ROOT = Path(__file__).resolve().parents[2]
# What stands behind the name of a home: `/h-` with 8 letters, and `/run/kernel.sock`.
ROOM = 11 + 16
MOST_BYTES = 103
START_S, END_S = 60.0, 30.0
# Of a kernel that is starting.
NOT_UP = frozenset({"ERR_KERNEL_NOT_RUNNING", "ERR_CONNECTION_LOST"})


def kernel_binary() -> Path:
    named = os.environ.get("HARNESS_KERNEL_BIN")
    places = [Path(named)] if named else []
    places += [ROOT / f".cache/target/{kind}/harness-kernel" for kind in ("release", "debug")]
    for place in places:
        if place.is_file():
            return place
    raise ExperimentError(
        "ERR_EXPERIMENT_KERNEL", "the kernel is not built: scripts/check.sh --only build-rust"
    )


def short_base(token: str) -> Path:
    """A folder with a short name for everything that needs an address, outside of the project."""
    for folder in (Path(tempfile.gettempdir()), Path("/tmp")):
        base = folder.resolve() / f"hx-{token}"
        if len(os.fsencode(base)) + ROOM <= MOST_BYTES:
            return base
    raise ExperimentError("ERR_EXPERIMENT_PLACE", "the folder for temporary files has a long name")


@contextmanager
def alone(out: Path, base: Path) -> Iterator[None]:
    """Nobody else works in `out` meanwhile. So a short name that is still in `base` is one of a
    program that was killed, and it goes away before and after."""
    with locked(out):
        _forget_names(base)
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            yield
        finally:
            _forget_names(base)
            # A folder of an attempt that could not be removed stays, and so does this one.
            if not any(base.iterdir()):
                base.rmdir()


def _forget_names(base: Path) -> None:
    for name in base.glob("h-*"):
        if name.is_symlink():
            name.unlink()


@contextmanager
def registry(home: Path, base: Path) -> Iterator[KernelClient]:
    """The kernel of `home`, and a connection to it as the program."""
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    name = base / f"h-{secrets.token_hex(4)}"
    name.symlink_to(home, target_is_directory=True)
    try:
        # It ends when this pipe closes, so it never outlives this program.
        kernel = subprocess.Popen(
            [str(kernel_binary()), "--app-home", str(name), "--stop-when-stdin-closes"],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            with _connect(kernel, name) as client:
                yield client
        finally:
            _stop(kernel)
    finally:
        name.unlink()


def _connect(kernel: subprocess.Popen[bytes], home: Path) -> KernelClient:
    """As soon as the kernel answers. Its socket has a name a moment before anybody listens on it,
    and one that was killed leaves its name there."""
    until = time.monotonic() + START_S
    while True:
        # The tokens are there before the socket is.
        if (home / "run" / "kernel.sock").exists():
            try:
                return KernelClient.connect(home, "system")
            except KernelError as error:
                if error.code not in NOT_UP:
                    raise
        if kernel.poll() is not None or time.monotonic() > until:
            raise ExperimentError("ERR_EXPERIMENT_KERNEL", "the kernel did not open its door")
        time.sleep(0.02)


def _stop(kernel: subprocess.Popen[bytes]) -> None:
    if kernel.stdin is not None:
        kernel.stdin.close()
    try:
        kernel.wait(END_S)
    except subprocess.TimeoutExpired:
        kernel.kill()
        kernel.wait()
