"""Measures the app that was built: its size, the time to a page that is signed in, and its memory.

`apps/desktop/build.sh --measure` calls it. Each run is the program of the app with `--check`:
nobody sees a window, and nothing takes the focus. The kernel and the page are the real ones of
this checkout, in a home of their own that is thrown away. The result is
`docs/desktop.measured.json`.
"""

from __future__ import annotations

import json
import os
import platform
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
RUNS = 7
WORDS = {
    line.split(" = ")[0]: line.split('"')[1]
    for line in (ROOT / "brand.toml").read_text("utf-8").splitlines()
    if ' = "' in line
}


def machine() -> dict[str, Any]:
    def ask(name: str) -> str:
        said = subprocess.run(["/usr/sbin/sysctl", "-n", name], capture_output=True, text=True)
        return said.stdout.strip()

    return {
        "chip": ask("machdep.cpu.brand_string"),
        "memory_gib": int(ask("hw.memsize") or 0) >> 30,
        "macos": platform.mac_ver()[0],
    }


def wait_for(place: Path) -> None:
    end = time.monotonic() + 60
    while time.monotonic() < end:
        with socket.socket(socket.AF_UNIX) as line:
            try:
                line.connect(str(place))
                return
            except OSError:
                time.sleep(0.05)
    raise SystemExit("the kernel does not answer")


def one_run(app: Path, home: Path, person: Path, program: Path, number: int) -> dict[str, Any]:
    file = person / f"found-{number}.json"
    words = {
        **os.environ,
        "APP_HOME": str(home),
        "HOME": str(person),
        "CFFIXED_USER_HOME": str(person),
        f"{WORDS['command'].upper()}_PROGRAM": str(program),
    }
    subprocess.run(
        [str(app / "Contents/MacOS/desktop"), "--check", str(file)], env=words, timeout=90
    )
    found: dict[str, Any] = json.loads(file.read_text("utf-8"))
    if found.get("is_good") is not True:
        raise SystemExit(f"run {number} was not good: {json.dumps(found)}")
    return found


def main(app: Path, image: Path) -> None:
    kernel = os.environ.get("HARNESS_KERNEL_BIN")
    node = os.environ.get("NODE", "node")
    if kernel is None:
        raise SystemExit("HARNESS_KERNEL_BIN has to name the kernel of this checkout")
    # The name of a Unix socket has a limit, so the home gets a short path.
    with tempfile.TemporaryDirectory(prefix="dt-", dir="/tmp") as folder:
        person = Path(folder)
        home = person / "home"
        home.mkdir(mode=0o700)
        program = person / "program"
        web = ROOT / "packages/cli/src/bin.ts"
        program.write_text(f"#!/bin/sh\nexec '{node}' '{web}' \"$@\"\n", "utf-8")
        program.chmod(0o700)
        with subprocess.Popen(
            [kernel, "--app-home", str(home), "--stop-when-stdin-closes"],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ) as running:
            wait_for(home / "run/kernel.sock")
            runs = [one_run(app, home, person, program, number) for number in range(RUNS)]
            if running.stdin is not None:
                running.stdin.close()
    # The first run fills the caches of the system, and is told alone.
    first, rest = runs[0], runs[1:]

    def middle(*names: str) -> int:
        def of(run: dict[str, Any]) -> float:
            value: Any = run
            for name in names:
                value = value[name]
            return float(value)

        return round(statistics.median(of(run) for run in rest))

    files = [file for file in app.rglob("*") if file.is_file()]
    result = {
        "measured_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "machine": machine(),
        "build": "release, not signed",
        "app_bytes": sum(file.stat().st_size for file in files),
        "image_bytes": image.stat().st_size,
        "program_bytes": (app / "Contents/MacOS/desktop").stat().st_size,
        "runs": len(rest),
        "first_signed_in_ms": first["signed_in_ms"],
        "median_served_ms": middle("served_ms"),
        "median_signed_in_ms": middle("signed_in_ms"),
        "median_shell_kib": middle("memory", "shell_kib"),
        "median_web_kib": middle("memory", "web_kib"),
        "median_web_view_kib": middle("memory", "web_view_kib"),
        "what": "From the start of the program to a page that is signed in, with a kernel that "
        "works already and the page served by the sources of the checkout. The memory of the web "
        "view is that of the system's own programs that began after the app; another app can have "
        "started one of them.",
    }
    place = ROOT / "docs/desktop.measured.json"
    place.write_text(json.dumps(result, indent=2) + "\n", "utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
