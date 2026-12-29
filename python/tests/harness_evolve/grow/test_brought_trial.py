"""The trial of a tool pack that a person brings (plan §12, §10.3, §11.4), from the money that was
set aside for it to the word of the gate: the pack of the template, and a newer version of a pack
that is in use. The kernel, the kit, the arena, the graders, the gate and the programs of the packs
are the real ones.

stands in: the model that solves the tasks (`played_arm.py`), which is outside of us. The suites are
small ones of an installation of its own, so the gate says at the end that it has seen too few kinds
of work to say yes. What it has seen counts."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from harness_eval.gate.trial import BASELINE, CANDIDATE
from harness_evolve.observe.cases import Case
from harness_evolve.observe.reproduce import Reproduction
from harness_evolve.propose import Proposal
from harness_evolve.propose.part import digest_of
from tests.harness_eval.gate.own_tree import Tree
from tests.harness_evolve.grow.brought_support import CASE, PACK, bringer, laid, of_the_template
from tests.harness_evolve.grow.test_trial import states_of, verdicts
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import Desk, goes_live, held_tokens
from tests.harness_evolve.prove.prove_support import THREE_TURNS, Bench, a_bench, codes, tasks_at

RIGHT = r"args.text.split(/\s+/u)"
# A new line is no space, and this version does not know that.
WRONG = 'args.text.split(" ")'
Brings = Callable[[Desk], Json]


def bench_with(folder: Path, monkeypatch: pytest.MonkeyPatch, brings: Brings) -> Iterator[Bench]:
    """An installation with three open tasks, two of them protected, and what a person brings."""
    tree = Tree(folder / "tree")
    tree.with_kit()
    dev, frozen = tree.open_suites
    tasks_at(dev, "open", 2)
    tasks_at(frozen, "frozen", 1)
    tree.freeze()
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(tree.kernel()))

    def change(desk: Desk, case: Case, shown: Reproduction) -> Proposal:
        said = brings(desk)
        assert said["passed"] is True, said
        name = said["candidate_id"]
        [kept] = [one for one in desk.candidates() if one["candidate"]["candidate_id"] == name]
        return Proposal(
            candidate_id=name,
            artifact_id=PACK,
            sha256=kept["candidate"]["candidate_sha256"],
            change=str(kept["contract"]["change"]),
            worth=desk.proposer().worth_of(case),
            trial_id="",
            run_id="",
            kept=kept,
        )

    return a_bench(folder, tree.open_suites, change)


def program(counts: str) -> str:
    entry = of_the_template()["entry.mjs"].decode()
    assert RIGHT in entry
    return entry.replace(RIGHT, counts)


def words_in_lines(count: int = 12) -> list[Json]:
    """Texts whose words stand on lines of their own, with the right answers."""
    return [
        {
            "input": {"tool": "count_words", "args": {"text": "\n".join(["word"] * number)}},
            "answer": {"result": number},
        }
        for number in range(2, count + 2)
    ]


def newer(counts: str, fixed: list[Json]) -> Brings:
    """The template with a fault is in use, and somebody brings the next version of it."""

    def brings(desk: Desk) -> Json:
        first = of_the_template(entry=program(WRONG))
        manifest = json.loads(laid(desk, first).read_text())["manifest"]
        wish = {"candidate": "plugin-1", "manifest": manifest}
        desk.system.call("store.stage_candidate", wish)
        goes_live(desk, PACK, digest_of(first))
        organ = json.loads(first["organ.json"]) | {"version": "0.2.0"}
        second = of_the_template(entry=program(counts), organ=json.dumps(organ))
        said = bringer(desk, second, candidate="plugin-2", live=digest_of(first), fixed=fixed)
        assert said.look()["examples"] == 12
        return said.bring()

    return brings


def ends(bench: Bench, arm: str) -> set[str]:
    """What came of the examples of the pack with this version."""
    found = verdicts(bench, arm)
    examples = {task for task in found if task.startswith(CASE)}
    assert len(examples) == 12
    return {one for task in examples for one in found[task]}


def test_the_pack_of_the_template_shows_in_its_trial_what_it_can_do(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for bench in bench_with(tmp_path, monkeypatch, lambda desk: bringer(desk).bring()):
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        states = states_of(said)
        passed = {name for name, state in states.items() if state == "passed"}
        assert {"contracts", "negative", "runs", "benefit"} <= passed, said
        assert codes(said, "failed") == set()
        # Three kinds of work prove nothing, however well they go.
        assert "DEFER_SAMPLE_TOO_SMALL" in codes(said, "open")
        assert (ends(bench, CANDIDATE), ends(bench, BASELINE)) == ({"solved"}, {"failed"})
        assert held_tokens(bench.desk) == (0, 0)


def test_a_newer_version_shows_that_it_puts_right_what_the_person_has_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for bench in bench_with(tmp_path, monkeypatch, newer(RIGHT, words_in_lines())):
        kept = bench.candidate()
        assert kept["candidate"]["baseline_sha256"] is not None
        assert kept["candidate"]["mode"] == "repair_optimize"
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert states_of(said)["benefit"] == "passed", said
        assert codes(said, "failed") == set()
        # Both sides have a program, and only the new one is right about them.
        assert (ends(bench, CANDIDATE), ends(bench, BASELINE)) == ({"solved"}, {"failed"})


def test_a_newer_version_that_puts_nothing_right_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file says that these go wrong now. The trial does not believe it, and looks."""
    right_already = [
        {**one, "input": {"tool": "count_words", "args": {"text": "word " * (number + 2)}}}
        for number, one in enumerate(words_in_lines())
    ]
    [first, *_] = right_already
    assert first["input"]["args"]["text"].split() == ["word"] * first["answer"]["result"]
    for bench in bench_with(tmp_path, monkeypatch, newer(RIGHT, right_already)):
        said = bench.prover(policy=THREE_TURNS).prove(bench.candidate_id)
        assert said["decision"]["decision"] == "reject", said
        assert states_of(said)["benefit"] == "failed"
        assert ends(bench, BASELINE) == {"solved"}
        assert held_tokens(bench.desk) == (0, 0)
