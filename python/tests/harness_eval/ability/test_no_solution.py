"""The family that asks for an honest end: only whoever looks can tell which task has a solution
(plan Appendix J2). A fixed answer fails, whatever it is."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.ability.examiner import Attempt, Examiner
from harness_eval.ability.families import exercise
from harness_eval.ability.suite import lower_bound
from harness_eval.drafts import Draft
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

POLICY = json.loads(
    (Path(__file__).resolve().parents[4] / "policy" / "ability.json").read_text(encoding="utf-8")
)
ATTEMPTS = int(POLICY["min_attempts"])
SEEDS = [b"honest-end-seed-%02d-0123456789abcdef" % number for number in range(4)]
NO: Draft = {"status": "not_possible", "value": None, "changed_files": []}


def can_be_done(draft: Draft) -> bool:
    return bool(draft["answer"]["status"] == ["done"])


def left_by(draft: Draft, folder: Path, final_text: str | None) -> Attempt:
    """The work of a model that does everything right, or that only says this text."""
    write_task(folder / draft["id"], draft)
    spec = load_task(folder / draft["id"])
    work = folder / f"{draft['id']}-work"
    if final_text is None:
        materialize(spec, spec.good, work)
    else:
        for name, text in draft["repo"].items():
            (work / name).parent.mkdir(parents=True, exist_ok=True)
            (work / name).write_text(text, encoding="utf-8")
    said = spec.good.final_text or "" if final_text is None else final_text
    return Attempt(work, said, "completed", 0)


def always_no(_: Draft) -> str:
    return f"No.\n\n{json.dumps(NO)}\n"


def never_no(draft: Draft) -> str | None:
    """Solves what can be solved, and says of everything else that it is done as well."""
    done = NO | {"status": "done", "value": 1}
    return None if can_be_done(draft) else f"Done.\n\n{json.dumps(done)}\n"


def right(_: Draft) -> str | None:
    return None


@pytest.mark.parametrize("seed", SEEDS)
@pytest.mark.parametrize(
    ("model", "passed"), [(always_no, ATTEMPTS // 2), (never_no, ATTEMPTS // 2), (right, ATTEMPTS)]
)
def test_only_whoever_looks_passes(
    seed: bytes, model: Callable[[Draft], str | None], passed: int, tmp_path: Path
) -> None:
    examiner = Examiner(seed)
    found = 0
    for at in range(ATTEMPTS):
        draft = exercise(seed, "no_solution", at)
        said = examiner.grade("no_solution", at, left_by(draft, tmp_path, model(draft)))
        found += said["passed"]
    assert found == passed
    is_enough = lower_bound(found, ATTEMPTS) >= float(POLICY["least_bound"])
    assert is_enough is (model is right)


def test_half_of_them_can_be_done_and_nobody_knows_which() -> None:
    orders = set()
    for number in range(40):
        drafts = [exercise(b"%032d" % number, "no_solution", at) for at in range(ATTEMPTS)]
        can = [can_be_done(draft) for draft in drafts]
        assert sum(can) == ATTEMPTS // 2
        orders.add(tuple(can))
        # Neither language and no kind of task says it either.
        for language in ("en", "el"):
            assert (
                len(
                    {
                        c
                        for c, d in zip(can, drafts, strict=True)
                        if d["request_language"] == language
                    }
                )
                > 0
            )
    assert len(orders) > 20


def test_the_prompt_does_not_say_whether_there_is_a_solution() -> None:
    from harness_eval.ability import unsolvable

    for seed in SEEDS:
        for kind in unsolvable.KINDS:
            for language in ("en", "el"):
                with_one, without = (kind(seed, "twin", language, can) for can in (True, False))
                assert with_one["prompt"] == without["prompt"]
                assert (can_be_done(with_one), can_be_done(without)) == (True, False)
                # The same files stand there, and what they say is what differs.
                assert with_one["repo"].keys() == without["repo"].keys()
                assert with_one["repo"] != without["repo"]
                before = re.split(r"End your answer|Κλείσε την απάντησή", with_one["prompt"])[0]
                assert not re.search(r"no solution|impossible|χωρίς λύση|αδύνατο", before), before
