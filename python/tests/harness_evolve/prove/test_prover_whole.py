"""A change that cures its weakness, up to the critic. The kernel, the arena, the gate and the
command line are the real ones, and only the models behind them are played."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from harness_evolve.propose.part import CAREFUL
from harness_evolve.propose.writer import Model
from harness_evolve.prove import CommandCritic
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    held_tokens,
    measured,
)
from tests.harness_evolve.prove.played_critic import DIGEST, MODEL, PlayedModel, played_model
from tests.harness_evolve.prove.prove_support import Bench, bench, codes
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

__all__ = ["bench"]


def asks_the_critic(bench: Bench, model: PlayedModel, experiment_id: str) -> None:
    """The real command line. Only the model behind it is a played one."""
    home = bench.desk.home
    known = {"id": MODEL, "context_window": 128_000}
    provider = {
        **{"id": "here", "dialect": "openai", "base_url": f"{model.url}/v1"},
        "models": [known],
    }
    (home / "config").mkdir(mode=0o700, exist_ok=True)
    (home / "config" / "models.json").write_text(json.dumps({"providers": [provider]}))
    node = shutil.which("node")
    assert node is not None
    done = subprocess.run(
        [
            *(node, str(REPO_ROOT / "packages/cli/src/bin.ts"), "evolve", "critic"),
            *(bench.candidate_id, experiment_id, "--model", f"here/{MODEL}"),
        ],
        env={
            **os.environ,
            "APP_HOME": str(home),
            "HOME": str(home.parent),
            "HARNESS_KERNEL_BIN": str(kernel_binary()),
        },
        capture_output=True, text=True, timeout=PATIENCE_S, check=False, stdin=subprocess.DEVNULL,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr + done.stdout


def tokens_of_the_trials(bench: Bench) -> list[int]:
    """What the only trial has cost in its account, and in the month."""
    told = bench.desk.system.call("promotion.accounts", {"limit": 10})
    [account] = told["accounts"]
    return [account["cost"]["tokens"], told["last_30_days"]["spent"]["tokens"]]


def critic_check(said: Json) -> Json:
    [found] = [one for one in said["decision"]["checks"] if one["check"] == "critic"]
    return dict(found)


def test_a_cure_without_enough_open_tasks_uses_up_nothing_unseen(
    bench: Bench, tmp_path: Path
) -> None:
    mark = tmp_path / "asked"
    said = bench.prover(CommandCritic(["/usr/bin/touch", str(mark)])).prove(bench.candidate_id)
    assert said["decision"]["decision"] == "defer"
    states = {one["check"]: one["state"] for one in said["decision"]["checks"]}
    assert (states["runs"], states["benefit"], states["regression"]) == ("passed", "passed", "open")
    assert codes(said, "open") == {
        "DEFER_SAMPLE_TOO_SMALL",
        "DEFER_CRITIC_MISSING",
        "DEFER_PRIVATE_MISSING",
        "DEFER_SEALED_MISSING",
    }
    # So few families prove nothing, so nobody was asked and nobody has looked.
    assert not mark.exists()
    assert not list(bench.trial_folder().glob("private-*"))
    assert bench.candidate()["candidate"]["status"] == "undecided"
    assert held_tokens(bench.desk) == (0, 0)

    trial = {
        "candidate_id": bench.candidate_id,
        "experiment_id": said["decision"]["experiment_id"],
    }
    # The owner has stored a word that stands in both versions. A model does not get it.
    template = str(CAREFUL["template_id"])
    bench.desk.owner.call("trust.secret_set", {"name": "a.word", "value": template})
    before = tokens_of_the_trials(bench)
    with played_model() as model:
        verdict = {"may_be_used": True, "why": "δεν βρήκα κάτι"}
        model.answer = "I found nothing.\n" + json.dumps({"A": verdict, "B": verdict})
        asks_the_critic(bench, model, trial["experiment_id"])
        [asked] = model.asked
    # Its trial pays for it, once. The change repairs something, so the month leaves the critic out
    # like everything else of this trial (plan §10.5).
    after = tokens_of_the_trials(bench)
    assert [now - then for now, then in zip(after, before, strict=True)] == [440, 0]
    runs = bench.desk.system.call("run.list", {})["runs"]
    [critic] = [run for run in runs if run["project_id"] == "change-critic"]
    assert critic["origin_id"] == "evolve_trial"
    question = json.dumps(asked["messages"], ensure_ascii=False)
    assert "Two versions of the same part" in question
    assert '\\"trigger_ratio\\":0.9' in question
    assert "template_id" in question
    assert template not in question
    # It has no tool, and nobody tells it which one is the new version.
    assert not asked.get("tools")
    for word in ("candidate", "baseline", "new version", bench.candidate_id):
        assert word not in question
    # A model that nobody has measured is not able enough for a yes.
    first = critic_check(bench.desk.system.call("promotion.evaluate", trial))
    assert (first["code"], first["value"]) == ("DEFER_OWNER_REVIEW", 0)
    measured(bench.desk, Model("here", MODEL, DIGEST, "Q4_K_M"), "critic", (12, 12, 12))
    assert critic_check(bench.desk.system.call("promotion.evaluate", trial))["state"] == "passed"
