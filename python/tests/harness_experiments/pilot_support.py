"""A pilot of a test: its folders, and a word of the gate without the trial behind it."""

from __future__ import annotations

import json
import secrets
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_experiments.kernel import alone, kernel_binary, passphrase_of, short_base
from harness_experiments.pilot.learning import Bench
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.summary import WHOLE
from tests.harness_protocol.client_support import quiet_computer

PATIENCE_S = 600


@contextmanager
def a_bench(folder: Path, patch: pytest.MonkeyPatch) -> Iterator[Bench]:
    """The kernels of the pilot are told that this computer is quiet, or none of them allows work
    in the background while other checks run beside this one."""
    patch.setenv("HARNESS_SENSORS", str(quiet_computer(folder / "home")))
    out = folder / "out"
    out.mkdir()
    # Not the name of the test: the same test can run in another checkout at the same time.
    base = short_base(secrets.token_hex(3))
    with alone(out / "at-work", base):
        yield Bench(out, base, lambda _: None, is_quick=True)


def the_gate_says_yes(played: Path, shown: Json | None = None, step: str = "word") -> None:
    """stands in: a whole trial of the Arena, about two thousand attempts in an hour or more. The
    kernel has never judged this change here. The word is written down by the function of the
    kernel, with its mark, and what comes after it is real. `eval pilot e6` plays the whole
    trial. `shown` is the change, when the story has not kept its proposal, and `step` the name
    under which the story looks for the word."""
    steps = played / "steps"
    if shown is None:
        shown = json.loads((steps / "proposed.json").read_text("utf-8"))["kept"]["candidate"]
    word = {
        "format": "gate_decision/1",
        "candidate_id": shown["candidate_id"],
        "artifact_id": shown["artifact_id"],
        "trust_ring": shown["trust_ring"],
        "candidate_sha256": shown["candidate_sha256"],
        "baseline_sha256": shown["baseline_sha256"],
        "experiment_id": "plan-of-a-test",
        "decision": "accept",
        "decides": "owner",
        "checks": [
            {
                "check": check,
                "state": "passed",
                "code": "PASS",
                "text": "no comparison stands behind this word",
                "value": None,
                "needed": None,
            }
            for check in WHOLE
        ],
        "policy_sha256": load_policy().sha256,
        "evidence_sha256": "ab" * 32,
    }
    home = played / "home"
    done = subprocess.run(
        [
            str(kernel_binary(("debug",)).with_name("word-probe")),
            str(home),
            str(passphrase_of(home)),
        ],
        input=json.dumps(word),
        capture_output=True,
        text=True,
        timeout=PATIENCE_S,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    (steps / f"{step}.json").write_text(json.dumps({"decision": word}), encoding="utf-8")
