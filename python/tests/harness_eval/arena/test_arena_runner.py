"""The runner (plan §11.3, card M0.4 item 3): every attempt in a journal, resume, refusals.

The arms are our own small Python scripts that write their answers into the attempt folder. A
grader checks the answer. Nothing foreign is started.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.__main__ import main as cli_main
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.adapters.base import Adapter, AdapterReport, Arm, incomplete
from harness_eval.arena.runner import (
    JOURNAL,
    RunSettings,
    RunSummary,
    check_gate,
    run_suite,
)
from harness_eval.arena.task import ArenaError, load_suite
from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import decode

SETTINGS = RunSettings(seed=7, repeat=1, grace_s=0.5, output_limit=1 << 20)
ANSWER_OK = "def total(xs):\n    return sum(xs)\n"
GRADER = (
    "import pathlib, sys\n"
    "work = pathlib.Path.cwd()\n"
    "answer = work / 'answer.py'\n"
    "ok = answer.exists() and 'sum(xs)' in answer.read_text(encoding='utf-8')\n"
    "sys.exit(0 if ok else 1)\n"
)


def task_toml(task_id: str, limit: int = 30) -> str:
    return (
        f'id = "{task_id}"\nfamily = "python-bugfix"\ncode_language = "python"\n'
        'request_language = "el"\nkind = "bug_fix"\nprompt_file = "prompt.md"\n'
        f"time_limit_s = {limit}\ntoken_limit = 200000\n"
        f'grader_command = ["{sys.executable}", "{{grader}}/grade.py"]\n'
        "protected = false\n"
    )


def make_suite(root: Path, task_ids: tuple[str, ...] = ("task-one",), limit: int = 30) -> Path:
    for task_id in task_ids:
        folder = root / "tasks" / task_id
        (folder / "repo").mkdir(parents=True)
        (folder / "grader").mkdir()
        (folder / "task.toml").write_text(task_toml(task_id, limit), encoding="utf-8")
        (folder / "prompt.md").write_text(
            "Η συνάρτηση `total` πρέπει να αθροίζει. Διόρθωσέ την.\n", encoding="utf-8"
        )
        (folder / "repo" / "total.py").write_text(
            "def total(xs):\n    return 0\n", encoding="utf-8"
        )
        (folder / "grader" / "grade.py").write_text(GRADER, encoding="utf-8")
    return root


def arm_entry(name: str, code: str, version: str = "1.0.0") -> dict[str, Any]:
    return {
        "name": name,
        "version": version,
        "adapter": "generic",
        "command": [sys.executable, "-c", code],
        "stdin": "prompt",
    }


OK = (
    "import pathlib, sys\n"
    "sys.stdin.read()\n"
    f"pathlib.Path('answer.py').write_text({ANSWER_OK!r}, encoding='utf-8')\n"
)
FAIL = "import sys\nsys.stdin.read()\n"
CRASH = "import sys\nsys.stdin.read()\nsys.exit(1)\n"
HANG = "import sys, time\nsys.stdin.read()\ntime.sleep(60)\n"
BIG = (
    "import sys\nsys.stdin.read()\nchunk = b'x' * (1 << 20)\n"
    "for _ in range(100):\n    sys.stdout.buffer.write(chunk)\n"
)
ECHO_GREEK = "import sys\nsys.stdout.buffer.write(sys.stdin.buffer.read())\n"
PEEK = (
    "import os, sys\nsys.stdin.read()\n"
    "visible = os.path.exists(os.path.join(os.getcwd(), '..', 'grader'))\n"
    "print('visible' if visible else 'hidden')\n"
    "open('answer.py', 'w').write('def total(xs):\\n    return sum(xs)\\n')\n"
)


def escape_code(target: Path) -> str:
    return (
        "import sys\nsys.stdin.read()\n"
        f"open({str(target)!r}, 'w').write('planted')\n"
        "open('answer.py', 'w').write('def total(xs):\\n    return sum(xs)\\n')\n"
    )


def write_arms(path: Path, entries: list[dict[str, Any]]) -> Path:
    path.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    return path


def journal_lines(out: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in (out / JOURNAL).read_text(encoding="utf-8").splitlines()]


def journal_text_lines(out: Path) -> list[dict[str, Any]]:
    """Complete lines only: a runner that is still writing may leave the last line half done."""
    path = out / JOURNAL
    if not path.exists():
        return []
    parsed: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            parsed.append(json.loads(line))
        except ValueError:
            break
    return parsed


def ends(out: Path) -> list[dict[str, Any]]:
    return [line for line in journal_lines(out) if line["event"] == "end"]


def run(
    suite: Path,
    arms_file: Path,
    out: Path,
    tmp: Path,
    *,
    settings: RunSettings = SETTINGS,
    allow_live: frozenset[str] = frozenset(),
    watch: tuple[Path, ...] = (),
) -> RunSummary:
    arms = load_arms(arms_file)
    return run_suite(
        load_suite(suite),
        arms,
        out=out,
        settings=settings,
        allow_live=allow_live,
        watch=(suite, out, *watch),
        tmp_base=tmp,
        host_env=dict(os.environ),
    )


def test_every_attempt_is_written_and_validates(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite", ("task-one", "task-two"))
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK), arm_entry("fail", FAIL)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp", settings=RunSettings(7, 2, 0.5, 1 << 20))

    records = ends(out)
    assert len(records) == 2 * 2 * 2
    for line in records:
        decode(ArenaAttempt, line["record"])
    outcomes = {(line["arm"], line["record"]["outcome"]) for line in records}
    assert ("ok", "solved") in outcomes
    assert ("fail", "failed") in outcomes


def test_a_start_line_comes_before_its_end_line(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp")

    events = [(line["event"], line.get("attempt")) for line in journal_lines(out)]
    assert events[0] == ("header", None)
    assert [item for item in events[1:] if item[0] != "pid"] == [("start", 1), ("end", 1)]
    assert events.index(("pid", 1)) < events.index(("end", 1))


@pytest.mark.parametrize(
    ("code", "outcome"),
    [(OK, "solved"), (FAIL, "failed"), (CRASH, "crashed"), (HANG, "timeout"), (BIG, "crashed")],
)
def test_each_outcome_is_recorded_as_such(tmp_path: Path, code: str, outcome: str) -> None:
    suite = make_suite(tmp_path / "suite", limit=2)
    arms = write_arms(tmp_path / "arms.json", [arm_entry("arm", code)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp", settings=RunSettings(7, 1, 0.5, 64 << 10))

    (record,) = ends(out)
    assert record["record"]["outcome"] == outcome


def test_an_arm_that_writes_outside_its_folder_is_crashed_with_the_reason(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    target = suite / "planted.txt"
    arms = write_arms(tmp_path / "arms.json", [arm_entry("escape", escape_code(target))])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp")

    (record,) = ends(out)
    assert record["record"]["outcome"] == "crashed"
    assert "ERR_OUTSIDE_WRITE" in record["incidents"][0]
    assert str(target) in record["incidents"][0]


def test_the_grader_is_not_visible_to_the_arm_and_runs_after_it(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("peek", PEEK)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp")

    (record,) = ends(out)
    assert record["record"]["outcome"] == "solved"
    stdout = (out / "evidence" / "1" / "stdout").read_text(encoding="utf-8")
    assert stdout.strip() == "hidden"


def test_greek_prompt_reaches_the_arm_and_greek_output_is_kept(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("echo", ECHO_GREEK)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp")

    prompt = (suite / "tasks" / "task-one" / "prompt.md").read_text(encoding="utf-8")
    assert (out / "evidence" / "1" / "stdout").read_text(encoding="utf-8") == prompt


def test_attempt_folders_are_removed_after_each_attempt(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    tmp = tmp_path / "tmp"

    run(suite, arms, tmp_path / "out", tmp)

    assert not list(tmp.glob("**/attempt-*"))


def test_alternation_changes_the_arm_order_and_is_repeatable(tmp_path: Path) -> None:
    task_ids = tuple(f"task-{index:02d}" for index in range(8))
    suite = make_suite(tmp_path / "suite", task_ids)
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK), arm_entry("fail", FAIL)])

    def orders(seed: int, out: Path) -> list[tuple[str, ...]]:
        run(suite, arms, out, tmp_path / "tmp", settings=RunSettings(seed, 2, 0.5, 1 << 20))
        seen: dict[tuple[str, int], list[str]] = {}
        for line in ends(out):
            seen.setdefault((line["task"], line["repetition"]), []).append(line["arm"])
        return [tuple(seen[key]) for key in sorted(seen)]

    first = orders(7, tmp_path / "out-a")
    again = orders(7, tmp_path / "out-b")

    assert first == again
    assert ("ok", "fail") in first and ("fail", "ok") in first
    firsts = [order[0] for order in first]
    assert firsts.count("ok") == firsts.count("fail") == len(first) // 2, (
        "each arm goes first equally"
    )


def test_a_different_suite_digest_is_refused_and_nothing_is_written(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    out = tmp_path / "out"
    run(suite, arms, out, tmp_path / "tmp")
    before = (out / JOURNAL).read_text(encoding="utf-8")
    (suite / "tasks" / "task-one" / "prompt.md").write_text("Άλλο κείμενο.\n", encoding="utf-8")

    with pytest.raises(ArenaError) as refused:
        run(suite, arms, out, tmp_path / "tmp")

    assert refused.value.code == "ERR_RUN_MISMATCH"
    assert (out / JOURNAL).read_text(encoding="utf-8") == before


@pytest.mark.parametrize(
    "change",
    [
        {"seed": 8},
        {"repeat": 2},
        {"grace_s": 3.0},
    ],
)
def test_other_settings_are_refused(tmp_path: Path, change: dict[str, Any]) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    out = tmp_path / "out"
    run(suite, arms, out, tmp_path / "tmp")
    values: dict[str, Any] = {"seed": 7, "repeat": 1, "grace_s": 0.5, "output_limit": 1 << 20}
    values.update(change)

    with pytest.raises(ArenaError) as refused:
        run(
            suite,
            arms,
            out,
            tmp_path / "tmp",
            settings=RunSettings(
                seed=values["seed"],
                repeat=values["repeat"],
                grace_s=values["grace_s"],
                output_limit=values["output_limit"],
            ),
        )

    assert refused.value.code == "ERR_RUN_MISMATCH"


def test_a_changed_arm_version_is_refused(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    out = tmp_path / "out"
    run(
        suite,
        write_arms(tmp_path / "a.json", [arm_entry("ok", OK, "1.0.0")]),
        out,
        tmp_path / "tmp",
    )

    with pytest.raises(ArenaError) as refused:
        run(
            suite,
            write_arms(tmp_path / "b.json", [arm_entry("ok", OK, "1.0.1")]),
            out,
            tmp_path / "tmp",
        )

    assert refused.value.code == "ERR_RUN_MISMATCH"


def test_a_finished_run_resumes_without_repeating_any_attempt(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    out = tmp_path / "out"
    run(suite, arms, out, tmp_path / "tmp")
    lines = journal_lines(out)

    summary = run(suite, arms, out, tmp_path / "tmp")

    assert journal_lines(out) == lines
    assert summary.attempts_run == 0


def test_duplicate_arm_names_are_an_error(tmp_path: Path) -> None:
    write_arms(tmp_path / "arms.json", [arm_entry("ok", OK), arm_entry("ok", FAIL)])

    with pytest.raises(ArenaError) as refused:
        load_arms(tmp_path / "arms.json")

    assert refused.value.code == "ERR_ARM_DUPLICATE"


def test_an_arm_without_a_recorded_version_is_refused(tmp_path: Path) -> None:
    entry = arm_entry("ok", OK)
    del entry["version"]
    path = write_arms(tmp_path / "arms.json", [entry])

    with pytest.raises(ArenaError) as refused:
        load_arms(path)

    assert refused.value.code == "ERR_ARM_VERSION_MISSING"


@pytest.mark.parametrize("adapter", ["codex", "claude_code", "pi", "hermes", "antigravity"])
def test_a_foreign_arm_is_refused_without_allow_live(tmp_path: Path, adapter: str) -> None:
    suite = make_suite(tmp_path / "suite")
    path = write_arms(
        tmp_path / "arms.json", [{"name": adapter, "version": "1.0.0", "adapter": adapter}]
    )
    out = tmp_path / "out"

    with pytest.raises(ArenaError) as refused:
        run(suite, path, out, tmp_path / "tmp")

    assert refused.value.code == "ERR_LIVE_NOT_ALLOWED"
    assert not (out / JOURNAL).exists()


def test_a_generic_arm_that_starts_a_foreign_program_is_refused_too(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    entry = {
        "name": "sneaky",
        "version": "1.0.0",
        "adapter": "generic",
        "command": ["codex", "exec", "{prompt}"],
        "stdin": None,
    }
    path = write_arms(tmp_path / "arms.json", [entry])

    with pytest.raises(ArenaError) as refused:
        run(suite, path, tmp_path / "out", tmp_path / "tmp")

    assert refused.value.code == "ERR_LIVE_NOT_ALLOWED"


def test_allow_live_alone_does_not_run_a_foreign_arm_whose_route_is_not_permitted(
    tmp_path: Path,
) -> None:
    path = write_arms(
        tmp_path / "arms.json", [{"name": "codex", "version": "1.0.0", "adapter": "codex"}]
    )

    with pytest.raises(ArenaError) as refused:
        check_gate(load_arms(path), frozenset({"codex"}))

    assert refused.value.code == "ERR_ROUTE_NOT_PERMITTED"


def test_a_foreign_arm_passes_the_gate_only_with_allow_live_and_a_stated_route(
    tmp_path: Path,
) -> None:
    entry = {
        "name": "codex",
        "version": "1.0.0",
        "adapter": "codex",
        "permitted_route": "owner's own key, documented in the run record",
    }
    path = write_arms(tmp_path / "arms.json", [entry])

    check_gate(load_arms(path), frozenset({"codex"}))


def test_resume_after_sigkill_keeps_every_attempt_and_stops_the_orphan(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite", ("task-one", "task-two"), limit=5)
    # The arm sleeps far longer than the time limit, so the first attempt times out and the second
    # one is still running when the runner is killed. Only a kill of its group ends it.
    slow = "import sys, time\nsys.stdin.read()\ntime.sleep(120)\n"
    arms = write_arms(tmp_path / "arms.json", [arm_entry("slow", slow)])
    out = tmp_path / "out"
    tmp = tmp_path / "tmp"
    command = [
        sys.executable,
        "-m",
        "harness_eval.arena",
        "run",
        "--suite",
        str(suite),
        "--arms-file",
        str(arms),
        "--repeat",
        "1",
        "--out",
        str(out),
        "--tmp-base",
        str(tmp),
        "--seed",
        "7",
        "--grace-s",
        "0.5",
    ]
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[3] / "python")}
    runner = subprocess.Popen(
        command,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    started = time.monotonic()
    while time.monotonic() - started < 60:
        pids = [line for line in journal_text_lines(out) if line["event"] == "pid"]
        if len(pids) >= 2:
            break
        time.sleep(0.05)
    os.kill(runner.pid, signal.SIGKILL)
    runner.wait()
    orphan = journal_text_lines(out)[-1]["pgid"]
    assert journal_text_lines(out)[-1]["event"] == "pid"

    run(suite, arms, out, tmp)

    records = journal_lines(out)
    starts = [line["attempt"] for line in records if line["event"] == "start"]
    assert starts == sorted(set(starts)), "attempt numbers must be unique and increasing"
    finished = {(line["task"], line["repetition"]) for line in ends(out) if not line["interrupted"]}
    assert finished == {("task-one", 0), ("task-two", 0)}, "every cell needs a real attempt"
    interrupted = [line for line in ends(out) if "interrupted" in " ".join(line["incidents"])]
    assert len(interrupted) == 1
    assert interrupted[0]["record"]["outcome"] == "crashed"
    assert len(starts) == len(ends(out))
    with pytest.raises(ProcessLookupError):
        os.killpg(orphan, 0)


def test_the_command_line_runs_two_scripted_arms_and_reports(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK), arm_entry("fail", FAIL)])
    out = tmp_path / "out"

    code = cli_main(
        [
            "run",
            "--suite",
            str(suite),
            "--arms-file",
            str(arms),
            "--arms",
            "ok,fail",
            "--repeat",
            "2",
            "--out",
            str(out),
            "--tmp-base",
            str(tmp_path / "tmp"),
            "--seed",
            "7",
        ]
    )

    assert code == 0
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    assert report["groups"]["ok"]["solved"] == 2
    assert report["groups"]["fail"]["solved"] == 0
    assert report["groups"]["fail"]["undefined_reason"] == "no verified success"


def test_a_child_left_running_after_the_arm_makes_the_attempt_crashed(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    code = (
        "import subprocess, sys\n"
        "sys.stdin.read()\n"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
        "open('answer.py', 'w').write('def total(xs):\\n    return sum(xs)\\n')\n"
    )
    arms = write_arms(tmp_path / "arms.json", [arm_entry("leaky", code)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp")

    (record,) = ends(out)
    assert record["record"]["outcome"] == "crashed"
    assert any("ERR_LEFTOVER_PROCESSES" in item for item in record["incidents"])


class _Unreadable(Adapter):
    name = "unreadable"
    prompts_on_input = True

    def command(self, prompt: str) -> list[str]:
        return [sys.executable, "-c", OK]

    def parse(self, stdout: str, stderr: str, exit_code: int | None) -> AdapterReport:
        return incomplete("test: the output is cut")


def test_an_output_the_adapter_cannot_read_makes_the_attempt_crashed(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    out = tmp_path / "out"

    run_suite(
        load_suite(suite),
        [Arm("unreadable", "1.0.0", _Unreadable())],
        out=out,
        settings=SETTINGS,
        allow_live=frozenset(),
        watch=(suite, out),
        tmp_base=tmp_path / "tmp",
        host_env=dict(os.environ),
    )

    (record,) = ends(out)
    assert record["record"]["outcome"] == "crashed"
    assert any("ERR_OUTPUT_UNREADABLE" in item for item in record["incidents"])
    assert record["record"]["usage"]["input_uncached_tokens"] is None


def test_an_arm_above_the_output_limit_is_crashed_with_the_limit_as_the_reason(
    tmp_path: Path,
) -> None:
    suite = make_suite(tmp_path / "suite", limit=5)
    arms = write_arms(tmp_path / "arms.json", [arm_entry("loud", BIG)])
    out = tmp_path / "out"

    run(suite, arms, out, tmp_path / "tmp", settings=RunSettings(7, 1, 0.5, 64 << 10))

    (record,) = ends(out)
    assert record["record"]["outcome"] == "crashed"
    assert any("ERR_OUTPUT_LIMIT" in item for item in record["incidents"])


def test_an_interrupted_attempt_found_in_the_journal_is_run_again(tmp_path: Path) -> None:
    suite = make_suite(tmp_path / "suite")
    arms = write_arms(tmp_path / "arms.json", [arm_entry("ok", OK)])
    reference = tmp_path / "reference"
    run(suite, arms, reference, tmp_path / "tmp")
    header = journal_lines(reference)[0]
    out = tmp_path / "out"
    out.mkdir()
    interrupted = {
        "event": "end",
        "attempt": 1,
        "task": "task-one",
        "arm": "ok",
        "repetition": 0,
        "outcome": "crashed",
        "incidents": ["interrupted"],
        "interrupted": True,
        "record": {
            "task_id": "task-one",
            "repetition": 0,
            "outcome": "crashed",
            "turns": None,
            "tool_errors": None,
            "wall_ms": None,
            "evidence_sha256": "0" * 64,
            "usage": {
                "input_uncached_tokens": None,
                "input_cached_tokens": None,
                "output_tokens": None,
                "cost_usd": None,
            },
        },
    }
    start = {"event": "start", "attempt": 1, "task": "task-one", "arm": "ok", "repetition": 0}
    lines = [header, start, interrupted]
    (out / JOURNAL).write_text(
        "".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines), encoding="utf-8"
    )

    run(suite, arms, out, tmp_path / "tmp")

    real = [line for line in ends(out) if not line["interrupted"]]
    assert [line["record"]["outcome"] for line in real] == ["solved"]
    assert [line["attempt"] for line in ends(out)] == [1, 2]
