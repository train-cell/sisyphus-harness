"""Where the right answers of an exercise lie while a work is judged, and that they go away also
when something kills the one who judges: a real kernel, its real examiner and a real SIGKILL."""

from __future__ import annotations

import os
import signal
import subprocess
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from harness_protocol.client import KernelError
from tests.harness_eval.ability.exam_support import SEED, Line, right
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    remove_homes,
    start_kernel,
    wait_until,
)

RIGHT_VALUES = "expected.json"


@pytest.fixture
def temp(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """The temporary files of the kernel, in a folder that no other program uses."""
    seed = tmp_path / "seed"
    seed.write_text(SEED)
    folder = tmp_path / "temp"
    folder.mkdir()
    monkeypatch.setenv("HARNESS_EXAM_SEED", str(seed))
    monkeypatch.setenv("TMPDIR", str(folder))
    yield folder
    remove_homes()


def examiner_of(kernel: int) -> int | None:
    listed = subprocess.run(
        ["/bin/ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True, check=True
    ).stdout
    for line in listed.splitlines():
        pid, parent, *words = line.split(None, 2)
        if int(parent) == kernel and "harness_eval.ability" in "".join(words):
            return int(pid)
    return None


def is_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


@pytest.mark.parametrize("dies", ["the examiner", "the kernel with it"])
def test_no_right_value_stays_when_something_kills_the_judge(
    dies: str, temp: Path, tmp_path: Path
) -> None:
    home = make_home()
    kernel = start_kernel(home)

    def answers() -> list[Path]:
        return [path for folder in (home, temp) for path in folder.rglob(RIGHT_VALUES)]

    folder = tmp_path / "work"
    folder.mkdir()
    line = Line(home, folder)
    try:
        exam_id = line.begin_after()
        given = line.next(exam_id)
        run_id = line.run(given, right(given))
        with ThreadPoolExecutor(1) as pool:
            going = pool.submit(lambda: line.judge(exam_id, run_id))
            assert wait_until(lambda: bool(answers()) or going.done(), 120)
            places = [path for path in answers() if not path.is_relative_to(home / "run")]
            assert places == [], "nobody looks there when the kernel starts again"
            [name] = {path.relative_to(home / "run").parts[0] for path in answers()}
            assert (home / "run" / name).stat().st_mode & 0o777 == 0o700
            examiner = examiner_of(kernel.pid)
            assert examiner is not None
            if dies != "the examiner":
                kernel.kill()
            os.kill(examiner, signal.SIGKILL)
            with pytest.raises((KernelError, OSError)):
                going.result(timeout=120)
        if dies == "the examiner":
            assert answers() == []
            # Nobody has judged it, so it is judged now.
            assert line.judge(exam_id, run_id)["passed"] is True
        else:
            kernel.wait()
            assert wait_until(lambda: is_gone(examiner), 60)
            assert answers() != [], "nobody was there who could take them away"
            kernel = start_kernel(home)
        assert answers() == []
        assert list(temp.iterdir()) == []
    finally:
        line.system.close()
        kill_kernel(kernel)
