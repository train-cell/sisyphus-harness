"""The kernel that keeps the registrations of a folder of results (plan §11.4). It is the real one,
and a stop is a real SIGKILL."""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

from harness_experiments.kernel import alone, kernel_binary, registry, short_base


def test_a_kernel_that_was_killed_does_not_stop_the_next_one(tmp_path: Path) -> None:
    base, out = short_base("k-stale"), tmp_path / "out"
    home = out / "registry"
    with alone(out, base):
        home.mkdir(mode=0o700)
        name = base / "h-before"
        name.symlink_to(home, target_is_directory=True)
        kernel = subprocess.Popen(
            [str(kernel_binary()), "--app-home", str(name)], stderr=subprocess.DEVNULL
        )
        socket = home / "run" / "kernel.sock"
        while not socket.exists():
            assert kernel.poll() is None
            time.sleep(0.01)
        kernel.kill()
        kernel.wait()
        # Its socket is still there, and nobody listens on it.
        assert socket.exists()
        with registry(home, base) as client:
            assert client.call("arena.report", {"experiment_id": "e1"})["counts"] == []
    # The name that the killed one had is gone too.
    assert not base.exists()
