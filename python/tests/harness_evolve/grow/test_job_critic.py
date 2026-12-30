"""Who reads the words of the person in a job on offer (plan §11.4, H11). A critic gets both
versions of a change whole, and a job has in it what the person has typed. What a run had to keep
on this computer stays here then too.

The kernel, the engine and the command line are the real ones. stands in: the model that is asked
(`played_critic.py`), a small server here that says of itself, as Ollama does, whether it hands its
work on to another computer. It keeps every byte that comes to it."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_evolve.grow.grow import Grown
from harness_evolve.grow.job import grow_job
from harness_evolve.observe.cases import Case
from harness_evolve.observe.observer import Observer
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import Proposal
from tests.harness_evolve.grow.grow_support import proposal_of
from tests.harness_evolve.grow.job_support import GOAL, LOCAL, ZONE, asked
from tests.harness_evolve.grow.test_trial import Place
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk
from tests.harness_evolve.prove.played_critic import MODEL, PlayedModel, played_model
from tests.harness_evolve.prove.prove_support import Bench, killed
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

FAR = "https://far.invalid"
# In the sentence of a person each of these stands by itself, so a part of it is noticed too.
WORDS = [word for word in GOAL.split() if len(word) > 3]


class JobPlace(Place):
    """An installation in which the person has asked for the same on three mornings, in runs that
    had this rule about where their words may go."""

    privacy: Json = LOCAL

    def _grown(self, desk: Desk, case: Case, shown: Reproduction) -> Proposal:
        asked(desk, contract={"privacy": self.privacy})
        Observer(desk.system, desk.clock).look()
        outcome = grow_job(desk.system, desk.home, desk.clock, ZONE, "el")
        assert isinstance(outcome, Grown), outcome
        return proposal_of(desk, outcome, case)


@pytest.fixture
def place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> JobPlace:
    return JobPlace(tmp_path, monkeypatch)


def critic(bench: Bench, model: PlayedModel) -> subprocess.CompletedProcess[str]:
    """As the night starts it, with the yes of the person to a model that is away."""
    home = bench.desk.home
    known = {"id": MODEL, "context_window": 128_000}
    provider = {"id": "here", "dialect": "openai", "base_url": f"{model.url}/v1", "models": [known]}
    (home / "config").mkdir(mode=0o700, exist_ok=True)
    (home / "config" / "models.json").write_text(json.dumps({"providers": [provider]}))
    node = shutil.which("node")
    assert node is not None
    command = [node, str(REPO_ROOT / "packages/cli/src/bin.ts"), "evolve", "critic"]
    about = [bench.candidate_id, bench.trial_folder().name]
    return subprocess.run(
        [*command, *about, "--model", f"here/{MODEL}", "--yes"],
        env={
            **{**os.environ, "APP_HOME": str(home), "HOME": str(home.parent)},
            "HARNESS_KERNEL_BIN": str(kernel_binary()),
        },
        capture_output=True, text=True, timeout=PATIENCE_S, check=False, stdin=subprocess.DEVNULL,
    )  # fmt: skip


def is_told_nothing(bench: Bench) -> None:
    with played_model(FAR) as model:
        done = critic(bench, model)
        came = b"".join(model.heard).decode("utf-8")
    said = done.stdout + done.stderr
    assert came, "the server was asked who it is"
    assert done.returncode != 0 and model.asked == [], said
    assert "ERR_WORDS_STAY" in said and "bench model" in said
    # Neither whole nor in part, and the reason does not repeat them either.
    for word in WORDS:
        assert word not in came and json.dumps(word)[1:-1] not in came
        assert word not in said


def reads_them(bench: Bench, far: str | None) -> None:
    with played_model(far) as model:
        model.answer = "Nothing speaks against either of them."
        done = critic(bench, model)
    assert done.returncode == 0, done.stdout + done.stderr
    assert GOAL in json.dumps(model.asked, ensure_ascii=False)


def test_words_that_had_to_stay_here_go_only_to_a_critic_here(place: JobPlace) -> None:
    for bench in place.bench():
        killed(bench, "arena.record_run", "before")
        is_told_nothing(bench)
        reads_them(bench, None)


@pytest.mark.parametrize(
    ("is_local", "provider", "may"),
    [(True, "here", False), (False, "another", False), (False, "here", True)],
    ids=["kept here, though this provider is allowed", "for another provider", "for this one"],
)
def test_a_critic_elsewhere_reads_what_its_provider_was_allowed_to_have(
    place: JobPlace, is_local: bool, provider: str, may: bool
) -> None:
    # The model of these runs is `local`.
    place.privacy = {"local_only": is_local, "allowed_providers": [provider, "local"]}
    for bench in place.bench():
        killed(bench, "arena.record_run", "before")
        if may:
            reads_them(bench, FAR)
        else:
            is_told_nothing(bench)
