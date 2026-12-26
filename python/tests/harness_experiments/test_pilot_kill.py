"""A story that the system kills between what a step has done and its note about it (plan §11.4).
The same command goes on, nothing is done twice that may happen only once, and no name stays
behind."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

from harness_experiments.kernel import ROOT, alone, kernel_binary, serving
from harness_experiments.pilot.__main__ import names_of
from harness_experiments.pilot.person import Json
from tests.harness_experiments.pilot_support import PATIENCE_S, the_gate_says_yes
from tests.harness_protocol.client_support import quiet_computer

STORY = "no-gain"
# stands in: a kill from outside, which nobody could time. The program is the real one, and it kills
# itself when it is about to write down that a step is done.
KILLED = """
import os, signal, sys
from harness_experiments.pilot import __main__, learning

write, last = learning.write_atomically, sys.argv[1]

def write_or_die(place, text):
    if place.name == last:
        os.kill(os.getpid(), signal.SIGKILL)
    write(place, text)

learning.write_atomically = __main__.write_atomically = write_or_die
raise SystemExit(__main__.main(sys.argv[2:]))
"""


def _killed_at(note: str, out: Path) -> None:
    words = ("chain", STORY, "--quick", "--out", str(out))
    env = {**os.environ, "HARNESS_SENSORS": str(quiet_computer(out.parent / "home"))}
    done = subprocess.run(
        [sys.executable, "-c", KILLED, note, *words], cwd=ROOT, env=env, capture_output=True,
        text=True, timeout=PATIENCE_S, check=False,
    )  # fmt: skip
    assert done.returncode == -signal.SIGKILL, (note, done.stderr[-2000:])


def test_a_story_goes_on_after_a_kill_at_each_of_its_steps(tmp_path: Path) -> None:
    out = (tmp_path / "out").resolve()
    out.mkdir()
    steps = out / STORY / "steps"

    def noted(name: str) -> Json:
        found: Json = json.loads((steps / f"{name}.json").read_text(encoding="utf-8"))
        return found

    for name in ("fresh", "begin", "talk-002", "found", "news", "proposed"):
        _killed_at(f"{name}.json", out)
        assert not (steps / f"{name}.json").exists()
    # The story has ended here, and only its result is not written down.
    _killed_at(f"{STORY}.json", out)
    # The home was fresh before the person had switched anything on.
    assert noted("fresh")["said"]["switches"]["evolution_enabled"] is False
    assert len(noted("news")["cards"]) == 5

    # The person says yes, and is asked for it once.
    the_gate_says_yes(out / STORY)
    # The copy for the story that goes on from here is made, and once more by the next start.
    _killed_at("kept-home.json", out)
    kept = out / STORY / "accepted"
    assert (kept / "home" / "state" / "ledger.sqlite").is_file()
    (kept / "half").touch()
    _killed_at("yes.json", out)
    assert (out / STORY / "steps" / "kept-home.json").is_file()
    assert not (kept / "half").exists()
    assert (kept / "steps" / "word.json").is_file()
    _killed_at("shadow.json", out)
    assert noted("yes")["status"] == "approved"

    # The names of all these kernels lie in one place, and the next start takes them away.
    names = Path(tempfile.gettempdir()).resolve().glob("hx-*/h-*")
    places = {one.parent for one in names if one.readlink().is_relative_to(out)}
    base = names_of(out, STORY)
    assert places == {base}
    with alone(out / "at-work" / STORY, base):
        binary = kernel_binary(("debug",))
        with serving(out / STORY / "home", base, binary) as (_, system):
            [change] = system.call("promotion.candidates", {"limit": 100})["items"]
    assert change["candidate"]["candidate_id"] == noted("proposed")["candidate_id"]
    assert not base.exists()
