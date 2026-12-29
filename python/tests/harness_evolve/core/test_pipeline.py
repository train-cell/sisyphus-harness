"""A change of the program itself, from the weakness to a candidate that the kernel's own judge has
looked at (plan §10.8, H10 "Core change review")."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.core.check import MOST, OF
from harness_eval.core.closed import CLOSED, INSTEAD
from harness_evolve.propose import NoProposal, Proposal
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout
from tests.harness_evolve.core.core_bench import MODEL, CoreBench, a_core_bench, small_checkout


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return small_checkout(tmp_path_factory.mktemp("core") / "installation")


@pytest.fixture
def bench(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    yield from a_core_bench(checkout, tmp_path, monkeypatch)


def test_a_repair_of_the_program_becomes_a_candidate_that_the_judge_has_seen(
    bench: CoreBench,
) -> None:
    # Something smaller is tried first.
    made = bench.propose()
    assert isinstance(made, NoProposal)
    assert made.code == "covered"
    assert bench.smaller_ones_fail() > 0

    made = bench.propose()
    assert isinstance(made, Proposal), made
    [tests, patch] = bench.asked()
    assert (tests["step"], patch["step"]) == ("tests", "patch")
    assert "At least 10 of them" in tests["order"]
    # Whoever writes them hears before what no test can do there, and what it can do instead.
    assert [one.does for one in CLOSED if f"  - {one.does}\n" not in tests["order"]] == []
    assert [one for one in INSTEAD if one not in tests["order"]] == []
    assert CLOSED[0].does not in patch["order"]
    for one in (tests, patch):
        assert f"at least {MOST} of {OF}" in " ".join(one["order"].split())
    assert share.CODE in tests["order"]
    assert share.MORE in patch["order"]
    # The checkout of the author is gone, and the installation is as it was.
    assert not Path(tests["tree"]).exists()
    assert not bench.checkout.has_changes()

    [found] = [
        one
        for one in bench.desk.candidates()
        if one["candidate"]["candidate_id"] == made.candidate_id
    ]
    candidate = found["candidate"]
    assert (candidate["artifact_type"], candidate["trust_ring"]) == ("core_code", "ring_1")
    assert candidate["artifact_id"] == "core.packages.context"
    assert candidate["summary"]["files"] == [share.CODE, share.MORE]
    assert found["authors"] == [MODEL.named()]

    receipt = bench.desk.system.call("promotion.check_part", {"candidate_id": made.candidate_id})
    assert receipt["failed"] == []
    assert receipt["passed"]
    assert (receipt["negative_total"], receipt["negative_refused"]) == (10, 10)
    assert receipt["not_judged"] == 0


def test_a_change_that_the_judge_refuses_has_a_receipt_that_says_why(bench: CoreBench) -> None:
    """Its new tests pass, because nobody reads the types when they run."""
    bench.smaller_ones_fail()
    wrong = f'{share.REPAIRED}\nexport const least: number = "ένα";\n'
    bench.writes(patch={"files": {share.CODE: wrong}})
    made = bench.propose()
    assert isinstance(made, Proposal), made
    receipt = bench.desk.system.call("promotion.check_part", {"candidate_id": made.candidate_id})
    assert not receipt["passed"]
    failed = {one["check_id"]: one for one in receipt["failed"]}
    assert "is not assignable to type 'number'" in failed["types_typescript"]["detail"]
    assert failed["types_typescript"]["code"] == "ERR_CORE_TYPES_TYPESCRIPT"
    assert receipt["checks_passed"] == receipt["checks_total"] - len(failed)
