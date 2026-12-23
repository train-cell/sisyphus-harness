"""A kernel that a test program starts does not outlive that program. The program runs as a child
interpreter whose code is given on the command line, so no file is written. It starts a kernel
through the test support, prints the kernel's pid, and exits normally; the kernel must be gone
after that. This is the same test as packages/protocol/test/client/kernel-exit.test.ts."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

from tests.harness_protocol.client_support import make_home, prepare_tokens, remove_homes

PYTHON_ROOT = Path(__file__).resolve().parents[2]


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_a_kernel_a_program_starts_is_killed_when_the_program_exits() -> None:
    home = make_home()
    try:
        prepare_tokens(home)
        code = (
            "from pathlib import Path\n"
            "from tests.harness_protocol.client_support import start_kernel\n"
            f"child = start_kernel(Path({str(home)!r}))\n"
            'print("kernel", child.pid, flush=True)\n'
        )
        env = {**os.environ, "PYTHONPATH": str(PYTHON_ROOT)}
        program = subprocess.run(
            [sys.executable, "-c", code],
            cwd=PYTHON_ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=True,
        )
        pid = int(program.stdout.split()[1])
        assert pid > 0
        until = time.monotonic() + 5
        while _alive(pid) and time.monotonic() < until:
            time.sleep(0.025)
        assert not _alive(pid)
    finally:
        remove_homes()
