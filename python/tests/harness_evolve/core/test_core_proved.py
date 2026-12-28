"""A repair of the program goes the whole way of a trial (plan §10.8 steps 1 to 9): its weakness is
shown in the arena, the author repairs it, the judge of the kernel looks at it, the program as it is
and as it would be do the same tasks beside each other, and the gate says its word. The code of both
versions really runs in each attempt."""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_evolve.core.tried import CoreTried
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.reproduce import reproduce
from harness_evolve.propose import Proposal
from harness_evolve.prove import PLACE, Prover, Tasks
from tests.harness_eval.core import share
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench, small_checkout
from tests.harness_evolve.core.test_tried import NODE
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import a_case, using
from tests.harness_evolve.prove.prove_support import PLAYED, SEEN, tasks_at

GOOD = ("passed", "PASS")
MISSING = ("open", "DEFER_CONFORMANCE_MISSING")
ASKS = f"import {{ shareOf }} from '{{checkout}}/{share.CODE}'; console.log(shareOf(10, 0.25))"


@pytest.fixture
def bench(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    checkout = small_checkout(tmp_path_factory.mktemp("proved") / "installation")
    for made in a_core_bench(checkout, tmp_path, monkeypatch):
        made.case = using(a_case(CONTEXT_LOSS), SEEN)
        made.smaller_ones_fail()
        yield made


def arm(bench: CoreBench, checkout: str) -> Json:
    """The played model works with the program of the checkout that it is given."""
    root = bench.checkout.root
    roots = [root / "evals/dev", root / "evals/frozen", bench.desk.home / "evals"]
    told = bench.folder / "arm.json"
    said: Json = {"roots": [*map(str, roots)], "below": "**/tasks/*", "cured_from": 0.9}
    said |= {"only_old": [], "work": 1.0, "work_of_old": 1.0, "new_says": "2"}
    said |= {"asks": [str(NODE), "--input-type=module", "-e", ASKS]}
    told.write_text(json.dumps(said), encoding="utf-8")
    return {
        "name": "now",
        "version": "played-1",
        "adapter": "generic",
        "command": [sys.executable, str(PLAYED), checkout, str(told)],
        "stdin": "prompt",
        "usage_dialect": "openai_responses",
        "model_id": "local/small",
        "local": True,
    }


def checks(said: Json) -> dict[str, tuple[str, str]]:
    return {one["check"]: (one["state"], one["code"]) for one in said["decision"]["checks"]}


def test_a_repair_of_the_program_wins_its_trial_and_only_with_the_judge_and_the_base_of_now(
    bench: CoreBench,
) -> None:
    desk, root = bench.desk, bench.checkout.root
    desk.saw(bench.case)
    shown = reproduce(desk.system, desk.home, bench.case, arm(bench, str(root)))
    assert shown.is_reproduced, shown
    made = bench.pipeline().propose(bench.case, shown, (share.CODE,))
    assert isinstance(made, Proposal), made
    batches = desk.home / "evals" / "batches"
    tasks_at(batches / "private-1/evals/private", "private", 2)
    tasks_at(batches / f"sealed-{made.candidate_id}/evals/sealed", "sealed", 1)
    policy = load_policy()
    tasks = Tasks(desk.home, policy, (root / "evals/dev", root / "evals/frozen"))
    tried = CoreTried(arm(bench, PLACE), checkout=root)
    said = Prover(desk.system, desk.home, desk.clock, tried, tasks=tasks).prove(made.candidate_id)
    now = checks(said)
    told = "; ".join(f"{one['check']} {one['text']}" for one in said["decision"]["checks"])
    for name in ("ring0", "base", "contracts", "negative", "runs", "benefit"):
        assert now[name] == GOOD, f"{name}: {told}"
    # Three small tasks cannot exclude a loss, and nobody has looked for a reason against it yet.
    # So it is no yes.
    assert now["regression"] == ("open", "DEFER_SAMPLE_TOO_SMALL")
    assert now["critic"] == ("open", "DEFER_CRITIC_MISSING")
    assert said["decision"]["decision"] == "defer"
    assert said["decision"]["decides"] == "owner_merge"

    [trial] = (desk.home / "evals" / "trials").iterdir()
    wish: Json = {"candidate_id": made.candidate_id, "experiment_id": trial.name}

    def again() -> dict[str, tuple[str, str]]:
        return checks(desk.system.call("promotion.evaluate", wish))

    # With another judge the old receipt says nothing any more, and with the same one it does again.
    judge = root / "python/harness_eval/core/check.py"
    text = judge.read_text(encoding="utf-8")
    judge.write_text(f"{text}# άλλος κριτής\n", encoding="utf-8")
    now = again()
    assert (now["contracts"], now["negative"]) == (MISSING, MISSING)
    judge.write_text(text, encoding="utf-8")
    now = again()
    assert (now["contracts"], now["negative"]) == (GOOD, GOOD)
    # The settings of the tests belong to the judge too: with others the old tests are other ones.
    settings = ("vitest.config.cts", "conftest.py", "biome.json", "Cargo.toml")
    for name in (*settings, "packages/testkit/src/errors.ts"):
        rule = root / name
        text = rule.read_text(encoding="utf-8")
        rule.write_text(f"{text}\n", encoding="utf-8")
        assert again()["contracts"] == MISSING, name
        rule.write_text(text, encoding="utf-8")
        assert again()["contracts"] == GOOD, name

    # The code moves on, so this was compared with something that nobody uses any more.
    bench.checkout.write(share.CODE, share.FAULTY + "// άλλο\n")
    bench.checkout.commit()
    assert again()["base"] == ("failed", "REJECT_STALE_BASE")
    [kept] = [one["candidate"] for one in desk.candidates()
              if one["candidate"]["candidate_id"] == made.candidate_id]  # fmt: skip
    # That says nothing against the change itself, so the same weakness may be tried again.
    assert kept["status"] == "undecided"
