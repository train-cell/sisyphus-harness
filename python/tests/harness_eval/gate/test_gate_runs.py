"""The gate reads runs that the real arena has made (plan §11.3, H11 points 1, 2 and 4). Each test
changes one thing that a cheat or an accident could change, and the numbers no longer count."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable, Iterator, Mapping
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.limits import limits_of, with_limits
from harness_eval.arena.plan import RunLabels, RunSettings
from harness_eval.arena.runner import run_suite
from harness_eval.arena.task import load_suite
from harness_eval.gate.decide import decide
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import (
    CHANGED,
    KEPT_BACK,
    NO_WALL,
    NOT_DECLARED,
    NOT_NOW,
    SCORER,
    TOO_LATE,
    WAITS,
    Evidence,
)
from harness_eval.gate.facts import KnownRun
from harness_eval.gate.run import declare, run_stage
from harness_eval.gate.size import Size
from harness_eval.gate.tasks import BATCHES, OPEN_SUITES, one_as_two
from harness_eval.gate.trial import (
    AGAIN,
    BASELINE,
    CANDIDATE,
    FILE,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    SEALED,
)
from harness_eval.gate.trial import parse as parse_trial
from harness_eval.graders.authoring import write_task
from harness_eval.graders.sandbox import SANDBOX_EXEC
from tests.harness_eval.arena.arena_kit import CODE_FILE, SOLVED, code_draft
from tests.harness_eval.gate.gate_kit import POLICY
from tests.harness_eval.gate.runs_kit import (
    SIZE,
    SUBJECT,
    Bench,
    hangs_once,
    killed_graders,
    killed_in_an_attempt,
    script,
    unsteady,
)
from tests.harness_protocol.client_support import REPO_ROOT


@pytest.fixture(scope="module")
def whole(tmp_path_factory: pytest.TempPathFactory) -> Bench:
    """Every stage has run to its end. The tests below work on copies of its folder."""
    bench = Bench(tmp_path_factory.mktemp("whole"))
    bench.run(REGRESSION, PRIVATE, SEALED)
    return bench


@pytest.fixture
def copy(whole: Bench, tmp_path: Path) -> Iterator[Path]:
    """The trial in a home of its own, with its batches."""
    shutil.copytree(whole.root / "home", tmp_path / "home")
    yield tmp_path / "home" / whole.folder.relative_to(whole.root / "home")


TOKENS = {BASELINE: 4000, CANDIDATE: 2000}
PYTHON_ENV = {"PYTHONPATH": str(REPO_ROOT / "python"), "PATH": "/usr/bin:/bin"}


def codes(found: Evidence) -> set[str]:
    return {fault.code for fault in found.faults}


def test_whole_runs_become_rows_and_a_decision(whole: Bench) -> None:
    facts = whole.facts(looks=whole.looks(PRIVATE, SEALED))
    found = whole.gather(facts)
    assert found.faults == ()
    assert len(found.rows[REGRESSION]) == 2 * 2 * 3
    assert {row.arm for row in found.usual[PRIVATE]} == {BASELINE}
    assert all(row.solved and row.cost_usd is None for row in found.rows[REGRESSION])
    said = decide(found, POLICY)
    # Two tasks prove nothing, and that is all that keeps it from passing.
    assert (said.decision, set(said.codes)) == (
        "defer",
        {"DEFER_SAMPLE_TOO_SMALL", "DEFER_GAIN_NOT_PROVEN"},
    )
    checks = {check.check: check for check in said.checks}
    assert (checks["registration"].state, checks["runs"].state) == ("passed", "passed")
    ratio = checks["benefit"].value
    assert ratio is not None
    assert 0.4 < ratio < 0.7


def test_the_limits_come_from_what_the_old_version_usually_needs(whole: Bench) -> None:
    stage = whole.trial.stages[REGRESSION]
    usual = {row.task: row.tokens for row in whole.gather().usual[REGRESSION]}
    for task, limit in stage.limits[0].items():
        tokens = usual[task]
        assert tokens is not None
        assert limit["token_limit"] == int(POLICY.regression.limit_factor * tokens)


def test_the_declaration_names_itself_and_nothing_else_fits(whole: Bench, copy: Path) -> None:
    text = (copy / FILE).read_text(encoding="utf-8")
    assert parse_trial(text).experiment_id == whole.trial.experiment_id
    data = json.loads(text)
    for change in (
        data | {"more": 1},
        data | {"benefit": "luck"},
        data | {"money_unknown": 1},
        data | {"arms": {name: data["arms"][name] for name in (BASELINE, CANDIDATE)}},
        data | {"stages": {}},
        data | {"candidate_sha256": data["baseline_sha256"]},
        data | {"usual": {}},
        {name: value for name, value in data.items() if name != "usual"},
    ):
        with pytest.raises(GateError, match="ERR_TRIAL"):
            parse_trial(json.dumps(change, ensure_ascii=False))
    with pytest.raises(GateError, match="ERR_TRIAL"):
        parse_trial(json.dumps(data, indent=1))


def test_an_unseen_family_is_in_no_other_stage(whole: Bench) -> None:
    data = json.loads(whole.trial.text())
    seen = data["stages"][REGRESSION]["suites"][0]["tasks"][0]["family"]
    data["stages"][PRIVATE]["suites"][0]["tasks"][0]["family"] = seen
    with pytest.raises(GateError, match="no family of an unseen stage"):
        parse_trial(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")))


def _edit(place: Path, change: Callable[[str], str]) -> None:
    text = place.read_text(encoding="utf-8")
    after = change(text)
    assert after != text
    place.write_text(after, encoding="utf-8")


def test_a_journal_with_another_line_is_no_evidence(whole: Bench, copy: Path) -> None:
    def better(text: str) -> str:
        return text.replace('"verdict": "solved"', '"verdict": "failed"', 1)

    _edit(copy / f"{REGRESSION}-0" / "attempts.jsonl", better)
    assert codes(whole.gather(folder=copy)) >= {CHANGED}


def test_the_evidence_of_an_attempt_that_was_changed(whole: Bench, copy: Path) -> None:
    place = next((copy / f"{REGRESSION}-0" / "evidence").glob("*/transcript.txt"))
    _edit(place, lambda text: text.replace("5", "6"))
    assert codes(whole.gather(folder=copy)) >= {CHANGED}


def test_a_run_that_nobody_shows(whole: Bench, copy: Path) -> None:
    """The kernel has seen it begin and end. Somebody took its folder away."""
    shutil.rmtree(copy / f"{REGRESSION}-0")
    found = whole.gather(folder=copy)
    assert codes(found) == {WAITS, KEPT_BACK}
    assert decide(found, POLICY).decision == "reject"


def test_a_second_run_of_the_same_trial(whole: Bench) -> None:
    """Somebody has made the runs twice and shows the better ones."""
    other = KnownRun("arena-other", whole.registered, whole.registered, "9" * 64, 0, "8" * 64)
    facts = whole.facts()
    found = whole.gather(replace(facts, runs=(*facts.runs, other)))
    assert codes(found) == {KEPT_BACK}
    assert "arena-other" in found.faults[0].text


def test_a_run_that_the_kernel_does_not_know(whole: Bench) -> None:
    facts = whole.facts()
    assert codes(whole.gather(replace(facts, runs=facts.runs[1:]))) == {KEPT_BACK}


def test_a_run_whose_end_was_not_written_down(whole: Bench) -> None:
    facts = whole.facts()
    first = replace(facts.runs[0], finished_utc=None, journal_sha256=None)
    found = whole.gather(replace(facts, runs=(first, *facts.runs[1:])))
    assert codes(found) == {WAITS}


def test_a_journal_that_is_not_the_one_that_was_written_down(whole: Bench) -> None:
    facts = whole.facts()
    first = replace(facts.runs[0], journal_sha256="9" * 64)
    found = whole.gather(replace(facts, runs=(first, *facts.runs[1:])))
    assert codes(found) == {CHANGED}


def _cut(run: Path) -> None:
    """Only the header of the journal stays, with a digest that fits it. What is left looks like a
    run that has begun and was stopped before its first attempt."""
    journal = run / "attempts.jsonl"
    header, *_ = journal.read_bytes().split(b"\n")
    journal.write_bytes(header + b"\n")
    head = {"lines": 1, "sha256": hashlib.sha256(header).hexdigest()}
    (run / "attempts.head").write_text(json.dumps(head, sort_keys=True) + "\n", encoding="utf-8")
    shutil.rmtree(run / "evidence")
    for name in ("report.json", "arena-runs.json"):
        (run / name).unlink()


def test_a_run_that_was_cut_off_and_made_again(tmp_path: Path) -> None:
    """Somebody did not like its numbers, and the same command has made every attempt once more.
    Nothing in the folder says so, but the kernel was told of the first ones."""
    bench = Bench(tmp_path, {CANDIDATE: unsteady(tmp_path / "calls", [1, 2])})
    bench.run(REGRESSION)
    first = bench.facts()
    lost = {row.outcome for row in bench.gather(first).rows[REGRESSION] if row.arm == CANDIDATE}
    _cut(bench.folder / f"{REGRESSION}-0")
    # Also before the attempts are made again. It does not look like a run that goes on later.
    [fault] = [one for one in bench.gather(first).faults if one.stage == REGRESSION]
    assert (fault.code, "has 0 attempts" in fault.text) == (CHANGED, True)
    bench.run(REGRESSION)
    second = bench.facts()
    found = bench.gather(second)
    assert (lost, {row.outcome for row in found.rows[REGRESSION]}) == (
        {"solved", "failed"},
        {"solved"},
    )
    assert {fault.stage for fault in found.faults} == {PRIVATE, SEALED}, found.faults
    told = tuple(
        replace(now, results=was.results, results_sha256=was.results_sha256)
        for now, was in zip(second.runs, first.runs, strict=True)
    )
    again = bench.gather(replace(second, runs=told))
    of_run = [fault for fault in again.faults if fault.stage == REGRESSION]
    assert [fault.code for fault in of_run] == [CHANGED] * 3
    assert decide(again, POLICY).decision == "reject"


@pytest.mark.parametrize("more", [{"results": 5}, {"results_sha256": "9" * 64}])
def test_a_result_that_the_journal_does_not_show(whole: Bench, more: dict[str, Any]) -> None:
    facts = whole.facts()
    runs = (replace(facts.runs[0], **more), *facts.runs[1:])
    [fault] = whole.gather(replace(facts, runs=runs)).faults
    assert (fault.code, "the kernel was told of" in fault.text) == (CHANGED, True)


HOLDS = """
import sys
from pathlib import Path
from harness_eval.arena.journal import locked
with locked(Path(sys.argv[1])):
    print("held", flush=True)
    sys.stdin.read()
"""


@pytest.mark.parametrize("stage", [REGRESSION, PRIVATE, SEALED])
def test_a_run_in_which_somebody_works_at_this_moment(whole: Bench, stage: str) -> None:
    """Another process has the folder. The run is the same afterwards, so nothing is lost by it."""
    facts = whole.facts(looks=whole.looks(PRIVATE, SEALED))
    command = [sys.executable, "-c", HOLDS, str(whole.folder / f"{stage}-0")]
    with subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=PYTHON_ENV
    ) as other:
        assert other.stdout is not None
        assert other.stdout.readline() == "held\n"
        found = whole.gather(facts)
        assert other.stdin is not None
        other.stdin.close()
    assert [(fault.stage, fault.code) for fault in found.faults] == [(stage, NOT_NOW)]
    said = decide(found, POLICY)
    assert (said.decision, NOT_NOW in said.codes) == ("defer", True)
    assert whole.gather(facts).faults == ()


FEW_FILES = """
import json, os, resource, sys
from pathlib import Path
from harness_eval.gate.errors import GateError
from harness_eval.gate.evidence import gather
from harness_eval.gate.facts import parse
folder, *suites = map(Path, sys.argv[1:])
facts = parse(json.loads(sys.stdin.read()))
gather(facts, folder, tuple(suites))  # so that everything is loaded that has to be loaded
_, most = resource.getrlimit(resource.RLIMIT_NOFILE)
there = os.open("/", os.O_RDONLY)
os.close(there)
said = []
for more in range(9):
    resource.setrlimit(resource.RLIMIT_NOFILE, (there + more, most))
    try:
        said.append(sorted({fault.code for fault in gather(facts, folder, tuple(suites)).faults}))
    except GateError as error:
        said.append(error.code)
print(json.dumps(said))
"""


def test_a_computer_that_opens_no_more_files_changes_no_evidence(whole: Bench) -> None:
    """With each number of files that it may open, it says that it cannot read, or nothing."""
    facts = whole.facts(looks=whole.looks(PRIVATE, SEALED))
    done = subprocess.run(
        [sys.executable, "-c", FEW_FILES, str(whole.folder), *map(str, whole.open_suites)],
        input=json.dumps(facts.to_json()), capture_output=True, text=True, env=PYTHON_ENV,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said[-1] == []
    assert [NOT_NOW] in said
    assert all(one in ("ERR_TRIAL", [NOT_NOW], []) for one in said), said


def test_a_trial_that_was_registered_after_its_first_run(whole: Bench) -> None:
    registration = whole.facts().registration
    assert registration is not None
    late = replace(registration, registered_utc="2199-01-01T00:00:00.000Z")
    assert codes(whole.gather(whole.facts(registration=late))) == {TOO_LATE}


def _begun(whole: Bench, stage: str) -> datetime:
    """When the first attempt of a stage began, by the clock of the arena."""
    lines = (whole.folder / f"{stage}-0" / "attempts.jsonl").read_text("utf-8").splitlines()
    return min(
        datetime.fromisoformat(line["utc"])
        for line in map(json.loads, lines)
        if line["event"] == "start"
    )


@pytest.mark.parametrize(("seconds", "is_late"), [(4, False), (6, True)])
def test_a_run_that_was_made_before_the_kernel_heard_of_it(
    whole: Bench, seconds: int, is_late: bool
) -> None:
    """Whoever makes a run first and tells it afterwards could tell only the good ones. The clock
    of the runner may be a little behind that of the kernel."""
    told = (_begun(whole, PRIVATE) + timedelta(seconds=seconds)).isoformat()
    facts = whole.facts()
    of_stage = {
        run_id
        for header, _ in whole.began
        if header["identity"]["suite_sha256"] == whole.trial.stages[PRIVATE].suites[0].sha256
        for run_id in header["run"]["arena_run_ids"].values()
    }
    runs = tuple(
        replace(run, told_utc=told) if run.arena_run_id in of_stage else run for run in facts.runs
    )
    found = whole.gather(replace(facts, runs=runs))
    assert [(fault.stage, fault.code) for fault in found.faults] == [(PRIVATE, TOO_LATE)] * is_late


@pytest.mark.parametrize("told", [None, "yesterday", ""])
def test_a_run_of_which_nobody_knows_when_it_was_told(whole: Bench, told: str | None) -> None:
    facts = whole.facts()
    runs = (replace(facts.runs[0], told_utc=told), *facts.runs[1:])
    assert codes(whole.gather(replace(facts, runs=runs))) == {TOO_LATE}


@pytest.mark.parametrize("stage", [PRIVATE, SEALED])
@pytest.mark.parametrize(("seconds", "is_late"), [(4, False), (6, True)])
def test_a_look_that_was_counted_after_it_had_happened(
    whole: Bench, stage: str, seconds: int, is_late: bool
) -> None:
    asked = (_begun(whole, stage) + timedelta(seconds=seconds)).isoformat()
    looks = tuple(
        replace(look, asked_utc=asked)
        if look.suite_sha256 == whole.trial.stages[stage].suites[0].sha256
        else look
        for look in whole.looks(PRIVATE, SEALED)
    )
    found = whole.gather(whole.facts(looks=looks))
    codes_of = [(fault.stage, fault.code) for fault in found.faults]
    assert codes_of == [(stage, "REJECT_LOOK_NOT_COUNTED")] * is_late
    [check] = [one for one in decide(found, POLICY).checks if one.check == stage]
    assert (check.code == "REJECT_LOOK_NOT_COUNTED") == is_late


def _redeclared(whole: Bench, folder: Path, change: Callable[[dict[str, Any]], None]) -> Evidence:
    """The same runs under a declaration that says something else, and that agrees with itself: the
    second look has the protected tasks that the first one names."""
    data = json.loads(whole.trial.text())
    change(data)
    first, again = data["stages"][REGRESSION], data["stages"].pop(PROTECTED)
    [suite], [limits] = first["suites"], first["limits"]
    if tasks := [task for task in suite["tasks"] if task["protected"]]:
        again["suites"] = [{**suite, "tasks": tasks}]
        again["limits"] = [{task["task"]: limits[task["task"]] for task in tasks}]
        data["stages"][PROTECTED] = again
    text = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    trial = parse_trial(text)
    (folder / FILE).write_text(trial.text(), encoding="utf-8")
    return whole.gather(folder=folder)


@pytest.mark.parametrize(
    ("what", "change"),
    [
        ("the arms", lambda data: data["arms"][CANDIDATE].update(version="other")),
        ("the limits", lambda data: _first_limit(data).update(token_limit=9999)),
        ("the repetitions", lambda data: data["stages"][REGRESSION].update(repetitions=1)),
        ("the order", lambda data: data["stages"][REGRESSION].update(seed=8)),
        ("the judge", lambda data: data.update(judge_sha256="4" * 64)),
        # Whatever changes in a declaration, it is the one of another trial by its name.
        ("the label", lambda data: data.update(money_unknown=False)),
        ("the Python", lambda data: data.update(python_sha256="1" * 64)),
        (
            "the tasks",
            lambda data: data["stages"][REGRESSION]["suites"][0].update(sha256="2" * 64),
        ),
        ("the run that shows what is usual", lambda data: _usual(data)),
    ],
)
def test_a_declaration_that_is_not_the_one_of_the_runs(
    whole: Bench, copy: Path, what: str, change: Callable[[dict[str, Any]], None]
) -> None:
    found = _redeclared(whole, copy, change)
    assert NOT_DECLARED in codes(found)
    assert any(what in fault.text for fault in found.faults), found.faults


@pytest.mark.parametrize(
    ("stage", "change"),
    [
        (REGRESSION, {"protected": False}),
        (REGRESSION, {"family": "a family more"}),
        (PRIVATE, {"family": "another family"}),
        (SEALED, {"protected": True}),
    ],
)
def test_the_tasks_are_read_where_they_lie(
    whole: Bench, copy: Path, stage: str, change: dict[str, Any]
) -> None:
    """The digest of the suite is the right one, and what the declaration says of a task is not."""
    found = _redeclared(
        whole, copy, lambda data: data["stages"][stage]["suites"][0]["tasks"][0].update(change)
    )
    others = [fault for fault in found.faults if "other tasks lie there" in fault.text]
    assert [(fault.stage, fault.code) for fault in others] == [(stage, NOT_DECLARED)], found.faults


@pytest.mark.parametrize("name", ["private-0", "regression-0"])
def test_one_task_is_not_two_families(whole: Bench, copy: Path, name: str) -> None:
    """Whatever is proven counts families. The batch and the declaration say the same, and a task
    of the batch is another one of it, or one of the open tasks that everybody knows."""
    [batch] = (copy.parents[1] / "batches").glob("private-*/evals/private")
    second = batch / "tasks" / "private-1"
    [first] = [place for place in whole.root.glob(f"**/tasks/{name}") if place.is_dir()]
    shutil.copy(first / "prompt.md", second / "prompt.md")
    digest = load_suite(batch).digest
    found = _redeclared(
        whole, copy, lambda data: data["stages"][PRIVATE]["suites"][0].update(sha256=digest)
    )
    of_tasks = [fault for fault in found.faults if "the tasks of the stage" in fault.text]
    assert [(fault.stage, fault.code) for fault in of_tasks] == [(PRIVATE, NOT_DECLARED)]
    assert f"{name} and private-1 are one task" in of_tasks[0].text


def test_the_open_suites_have_no_task_twice() -> None:
    suites = [load_suite(root) for root in OPEN_SUITES]
    assert sum(len(suite.tasks) for suite in suites) >= 36
    assert one_as_two(suites) is None
    # The same task twice in one family is only a task that is done more often.
    assert one_as_two([suites[0], suites[0]]) is None


def test_a_run_that_was_made_for_something_else(tmp_path: Path) -> None:
    """Everything fits: the tasks, the arms, the limits, the order and the name of the trial. Only
    the runner was told that it tries the old version, not a change."""
    bench = Bench(tmp_path)
    declared, trial = bench.trial.stages[REGRESSION], bench.trial
    [suite] = bench.ground.suites(REGRESSION)
    run_suite(
        with_limits(suite, declared.limits[0]),
        bench.arms,
        out=bench.folder / f"{REGRESSION}-0",
        settings=RunSettings(declared.seed, declared.repetitions, bench.ground.grace_s),
        labels=RunLabels(suite.root.name, "baseline", trial.experiment_id),
        allow_live=frozenset(),
        tmp_base=bench.ground.tmp_base,
        host_env=bench.ground.host_env,
    )
    faults = [fault for fault in bench.gather().faults if fault.code == NOT_DECLARED]
    assert [fault.text for fault in faults] == [
        f"{REGRESSION}-0: the purpose is not what was declared"
    ]


def test_a_task_may_use_no_more_than_it_allows(whole: Bench, copy: Path) -> None:
    allowed = limits_of(load_suite(whole.open_suites[0]))["regression-0"]["token_limit"]
    found = _redeclared(
        whole, copy, lambda data: _first_limit(data).update(token_limit=allowed + 1)
    )
    assert any("ERR_LIMITS_TASK" in fault.text for fault in found.faults), found.faults


def test_unseen_tasks_that_were_changed_afterwards(whole: Bench, copy: Path) -> None:
    """The runs are whole and the declaration is as it was."""
    [batch] = (copy.parents[1] / "batches").glob("private-*")
    [task, _] = sorted(batch.glob("evals/private/tasks/*"))
    _edit(task / "prompt.md", lambda text: text + "\nThe answer is 5.\n")
    found = whole.gather(folder=copy)
    assert [(fault.stage, fault.code) for fault in found.faults] == [(PRIVATE, NOT_DECLARED)]


@pytest.mark.parametrize(
    "names",
    [
        None,
        {"private": "private-1"},
        {"private": "private-1", "sealed": "sealed-cand-2"},
        {"private": "../trials", "sealed": "sealed-cand-1"},
        {"private": "private-1/../private-2", "sealed": "sealed-cand-1"},
        {"private": 1, "sealed": "sealed-cand-1"},
        ["private-1", "sealed-cand-1"],
    ],
)
def test_a_trial_has_its_own_batches_and_no_others(whole: Bench, copy: Path, names: object) -> None:
    place = copy / BATCHES
    place.unlink()
    if names is not None:
        place.write_text(json.dumps(names), encoding="utf-8")
    with pytest.raises(GateError, match="ERR_TRIAL"):
        whole.gather(folder=copy)


def _first_limit(data: Mapping[str, Any]) -> dict[str, Any]:
    limits = data["stages"][REGRESSION]["limits"][0]
    found: dict[str, Any] = limits[sorted(limits)[0]]
    return found


def _usual(data: dict[str, Any]) -> None:
    data["usual"][REGRESSION] = ["3" * 64]


def test_another_judge_than_the_one_that_is_here(whole: Bench, copy: Path) -> None:
    found = _redeclared(whole, copy, lambda data: data.update(judge_sha256="4" * 64))
    assert codes(found) >= {SCORER, NOT_DECLARED}


# The process of a runner, which works in the folder of a trial that is declared already.
RUNNER = """
import json, os, sys
from pathlib import Path
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.record import utc_now
from harness_eval.gate.run import Ground, run_stage
from harness_eval.gate.trial import FILE, REGRESSION, read
folder, suite, tmp_base, arms = map(Path, sys.argv[1:])
ground = Ground(folder, {REGRESSION: (suite,)}, tmp_base, dict(os.environ), grace_s=0.5)
def began(header):
    print(json.dumps([header, utc_now()]))
run_stage(ground, read(folder / FILE), load_arms(arms), REGRESSION, began)
"""


@pytest.mark.skipif(sys.platform != "darwin", reason="this is about sandbox-exec")
@pytest.mark.parametrize("has_wall", [True, False])
def test_code_that_was_judged_without_a_wall_proves_nothing(tmp_path: Path, has_wall: bool) -> None:
    """The grader is the real one. macOS puts no sandbox into another one, so a runner that is in
    one itself has a judge without a wall. Such code could have read the right answers."""
    suite = tmp_path / "code"
    write_task(suite / "tasks" / "total", code_draft("total"))
    solves = (
        f"import pathlib\nplace = pathlib.Path({CODE_FILE!r})\n"
        f"if place.exists():\n    place.write_text({SOLVED!r}, encoding='utf-8')\n"
    )
    scripts = {arm: solves + script(tokens, 5) for arm, tokens in TOKENS.items()}
    bench = Bench(tmp_path, scripts, (suite,))
    given = (bench.folder, suite, bench.ground.tmp_base, bench.root / "arms.json")
    command = [sys.executable, "-c", RUNNER, *map(str, given)]
    # A sandbox lets nobody start `ps`, and without it no runner begins.
    profile = (
        "(version 1)(allow default)(deny network*)"
        '(allow process-exec (with no-sandbox) (literal "/bin/ps"))'
    )
    done = subprocess.run(
        command if has_wall else [str(SANDBOX_EXEC), "-p", profile, *command],
        capture_output=True, text=True, env={**os.environ, **PYTHON_ENV}, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    bench.began.append(json.loads(done.stdout.splitlines()[0]))
    found = bench.gather()
    assert {row.outcome for row in found.rows[REGRESSION]} == {"solved"}
    walls = {row.isolation for row in found.rows[REGRESSION]}
    assert walls == {"macos-sandbox-exec" if has_wall else "none"}
    assert (NO_WALL in codes(found)) == (not has_wall)
    said = decide(found, POLICY)
    assert (said.decision, NO_WALL in said.codes) == (
        ("defer", False) if has_wall else ("reject", True)
    )


def test_a_trial_goes_on_where_it_stopped(tmp_path: Path) -> None:
    """The declaration is there and a stage has not run. Declaring again changes nothing, and other
    settings are refused."""
    bench = Bench(tmp_path)
    bench.run(REGRESSION)
    found = bench.gather()
    assert codes(found) == {WAITS}
    said = decide(found, POLICY)
    assert {"DEFER_PRIVATE_MISSING", "DEFER_SEALED_MISSING"} <= set(said.codes)
    again = declare(bench.ground, bench.arms, SIZE, SUBJECT, POLICY)
    assert again.experiment_id == bench.trial.experiment_id
    summary = run_stage(bench.ground, again, bench.arms, REGRESSION)
    assert [one.attempts_run for one in summary] == [0]
    other = Size({**SIZE.repetitions, REGRESSION: 3}, usual=1, seed=7)
    with pytest.raises(GateError, match="another trial"):
        declare(bench.ground, bench.arms, other, SUBJECT, POLICY)


@pytest.mark.parametrize("arm", [BASELINE, CANDIDATE])
def test_a_computer_that_is_switched_off_in_an_attempt_does_not_end_the_trial(
    tmp_path: Path, arm: str
) -> None:
    """Nobody has counted what the killed attempt used. It was made again, so the gate has a number
    for every repetition, and the killed one stays in the journal."""
    flag = tmp_path / "hang"
    scripts = {BASELINE: script(4000, 5), CANDIDATE: script(2000, 5)}
    bench = Bench(tmp_path, scripts | {arm: hangs_once(flag, scripts[arm])})
    killed_in_an_attempt(bench, REGRESSION, flag)
    bench.run(REGRESSION)
    found = bench.gather()
    assert codes(found) == {WAITS}
    [cut] = [row for row in found.rows[REGRESSION] if row.incident]
    # Both runs of the old version do the same, and either of them can be the first.
    assert cut.arm in ({CANDIDATE} if arm == CANDIDATE else {BASELINE, AGAIN})
    assert (cut.outcome, cut.tokens) == ("crashed", None)
    said = {one.check: one for one in decide(found, POLICY).checks}
    assert said["cost"].state == "passed", said["cost"]
    assert said["cost"].value == pytest.approx(0.5, abs=0.05)


def test_work_without_a_verdict_is_graded_again(tmp_path: Path) -> None:
    """On a busy computer a grader can end without a word. That is no reason to wait for a person,
    and the versions do not run again."""
    bench = Bench(tmp_path)
    with killed_graders(bench, REGRESSION, 2) as killed:
        bench.run(REGRESSION)
    assert len(killed) == 2
    report = json.loads((bench.folder / "regression-0" / "report.json").read_text("utf-8"))
    assert (report["valid"], len(report["regraded_attempts"])) == (True, 2)
    assert {row.outcome for row in bench.gather().rows[REGRESSION]} == {"solved"}


def test_a_grader_that_never_ends_well_stops_the_trial_and_it_goes_on_later(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    with (
        killed_graders(bench, REGRESSION, 1000),
        pytest.raises(ArenaError, match=r"ERR_GRADER: .* have no verdict.*same command goes on"),
    ):
        bench.run(REGRESSION)
    [out] = [one for one in bench.folder.iterdir() if one.name == "regression-0"]
    starts = (out / "attempts.jsonl").read_text("utf-8").count('"event": "start"')
    bench.run(REGRESSION)
    assert (out / "attempts.jsonl").read_text("utf-8").count('"event": "start"') == starts
    assert codes(bench.gather()) == {WAITS}


def test_a_candidate_that_answers_wrong_is_rejected(tmp_path: Path) -> None:
    """It is forty times cheaper, and it loses a protected task."""
    bench = Bench(tmp_path, {CANDIDATE: script(100, 6)})
    bench.run(REGRESSION)
    said = decide(bench.gather(), POLICY)
    assert (said.decision, "REJECT_PROTECTED_CASE" in said.codes) == ("reject", True)


def test_a_protected_task_that_failed_once_has_one_second_look(tmp_path: Path) -> None:
    """The run does this one task and no other one, with the old and the new version, as often as
    the rules say. Asked again, nothing is tried a third time."""
    often = POLICY.protected.repetitions
    bench = Bench(tmp_path, {CANDIDATE: unsteady(tmp_path / "calls", [1])})
    bench.run(REGRESSION)
    waits = bench.gather()
    faults = {fault.stage: fault.code for fault in waits.faults}
    assert faults == {name: WAITS for name in (PROTECTED, PRIVATE, SEALED)}
    first = decide(waits, POLICY)
    assert (first.decision, "REJECT_PROTECTED_CASE" in first.codes) == ("defer", False)
    bench.run(PROTECTED)
    found = bench.gather()
    assert {fault.stage for fault in found.faults} == {PRIVATE, SEALED}
    again = found.rows[PROTECTED]
    assert {row.task for row in again} == {"regression-0"}
    assert [sum(row.arm == arm for row in again) for arm in (BASELINE, AGAIN, CANDIDATE)] == [
        often,
        0,
        often,
    ]
    assert "REJECT_PROTECTED_CASE" not in decide(found, POLICY).codes
    [summary] = run_stage(bench.ground, bench.trial, bench.arms, PROTECTED)
    assert summary.attempts_run == 0


def test_a_protected_task_that_is_lost_a_second_time(tmp_path: Path) -> None:
    """Once in the first look and twice in the second one."""
    bench = Bench(tmp_path, {CANDIDATE: unsteady(tmp_path / "calls", [1, 3, 5])})
    bench.run(REGRESSION, PROTECTED)
    facts = bench.facts()
    said = decide(bench.gather(facts), POLICY)
    assert (said.decision, "REJECT_PROTECTED_CASE" in said.codes) == ("reject", True)
    # Nobody can take it away afterwards, because the kernel knows of its run.
    shutil.rmtree(bench.folder / f"{PROTECTED}-0")
    assert KEPT_BACK in codes(bench.gather(facts))


def test_a_second_look_goes_to_all_protected_tasks_and_to_no_others(whole: Bench) -> None:
    data = json.loads(whole.trial.text())
    again = data["stages"][PROTECTED]
    assert [task["task"] for one in again["suites"] for task in one["tasks"]] == ["regression-0"]
    assert again["repetitions"] == POLICY.protected.repetitions
    # Nobody was solved less often, so there was no run.
    assert not list(whole.folder.glob(f"{PROTECTED}*"))
    without = {name: one for name, one in data["stages"].items() if name != PROTECTED}
    other = data["stages"][REGRESSION]["suites"][0]["tasks"][1]
    limits = data["stages"][REGRESSION]["limits"][0]
    more = {**again, "limits": [limits], "suites": [{**again["suites"][0], "tasks": [other]}]}
    for stages in (without, {**without, PROTECTED: more}, {**without, PROTECTED: {}}):
        with pytest.raises(GateError, match="ERR_TRIAL"):
            parse_trial(
                json.dumps(
                    data | {"stages": stages},
                    ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                )
            )  # fmt: skip


def test_an_old_version_that_hides_its_tokens_cannot_be_compared(tmp_path: Path) -> None:
    silent = 'import sys\nsys.stdin.read()\nprint(\'{"final_text": "I do not know."}\')\n'
    with pytest.raises(GateError, match="how many tokens"):
        Bench(tmp_path, {BASELINE: silent})
