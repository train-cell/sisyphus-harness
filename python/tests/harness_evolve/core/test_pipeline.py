"""A change of the program itself, from the weakness to a candidate that the kernel's own judge has
looked at (plan §10.8, H10 "Core change review")."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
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
