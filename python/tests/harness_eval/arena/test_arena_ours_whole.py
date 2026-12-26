"""This harness in the real Arena (plan §11.1, H12): its program, its kernel, its sandbox and the
real grader, over three tasks of `evals/dev`. Only the model is played, by a server at an address of
its own, and what that server has counted is what the Arena has to write down."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import tomllib
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.adapters.ours import CHECKOUT, START
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.isolate import build_env, make_folders, write_home
from harness_experiments.final.live_rows import DRY_RUN
from harness_experiments.kernel import kernel_binary
from tests.harness_eval.arena.arena_kit import Bench, arms_file, wait_for

TASKS = CHECKOUT / "evals" / "dev" / "tasks"
MONEY, SLUG, LIMITS = "py-invoice-rounding", "ts-slug-feature", "none-limits-conflict"
MODEL = "played-model"
SWITCHED_ON = "note"
PATIENCE_S = 600
PRICE = {
    "input_per_mtok": 1,
    "cached_input_per_mtok": 0.1,
    "output_per_mtok": 5,
    "as_of": "2026-12-26",
}


def says(*chunks: dict[str, Any], finish: str = "stop", tokens: tuple[int, int, int]) -> Any:
    prompt, cached, output = tokens
    counts = {"prompt_tokens": prompt, "cached_tokens": cached, "completion_tokens": output}
    usage = {"dialect": "openai"} | counts
    return {"chunks": list(chunks), "finish": finish, "usage": usage}


def calls(*asked: tuple[str, dict[str, Any]], tokens: tuple[int, int, int]) -> Any:
    chunks: list[dict[str, Any]] = []
    for number, (name, values) in enumerate(asked):
        chunks.append({"type": "tool_call", "id": f"c{tokens[0]}-{number}", "name": name})
        chunks.append({"type": "tool_args", "text": json.dumps(values, ensure_ascii=False)})
    return says(*chunks, finish="tool_use", tokens=tokens)


def words(text: str, tokens: tuple[int, int, int], delay_ms: int = 0) -> Any:
    return says({"type": "text", "text": text, "delay_ms": delay_ms}, tokens=tokens)


def right(task: str) -> dict[str, Any]:
    text = (TASKS / task / "right-answers.toml").read_text(encoding="utf-8")
    first: dict[str, Any] = tomllib.loads(text)["right"][0]
    return first


def edit(task: str, path: str, old: str, text: str) -> tuple[str, dict[str, Any]]:
    whole = (TASKS / task / "repo" / path).read_bytes()
    assert old in whole.decode("utf-8")
    digest = hashlib.sha256(whole).hexdigest()
    return "edit", {"path": path, "digest": digest, "edits": [{"old": old, "text": text}]}


def scenes() -> list[dict[str, Any]]:
    """What the model does in each task. All of it is right, and one read goes wrong on the way."""
    slug = right(SLUG)["edit"][0]
    turns = {
        MONEY: [
            calls(("read", {"path": "billing/money.py"}), tokens=(1000, 0, 21)),
            calls(
                edit(
                    MONEY,
                    "billing/money.py",
                    "    return round(value)",
                    '    whole = int(abs(value) + Decimal("0.5"))\n'
                    "    return -whole if value < 0 else whole",
                ),
                tokens=(1100, 1000, 43),
            ),
            calls(("bash", {"command": "ls tests"}), tokens=(1200, 1100, 17)),
            words("A half cent now rounds away from zero.", (1300, 1200, 11)),
        ],
        SLUG: [
            calls(("read", {"path": "src/slugs.ts"}), tokens=(2000, 0, 19)),
            calls(("read", {"path": "src/slug.ts"}), tokens=(2100, 2000, 23)),
            calls(
                edit(SLUG, slug["path"], slug["find"].strip(), slug["replace"].strip()),
                tokens=(2200, 2100, 57),
            ),
            words("slugify takes maxLength now.", (2300, 2200, 9)),
        ],
        LIMITS: [
            calls(
                ("read", {"path": "config/limits.toml"}),
                ("read", {"path": "config/service.toml"}),
                tokens=(3000, 0, 29),
            ),
            words(right(LIMITS)["final_text"], (3100, 3000, 71)),
        ],
    }
    return [scene(task, played) for task, played in turns.items()]


def scene(task: str, played: list[Any]) -> dict[str, Any]:
    model = {"id": MODEL, "provider": "played"}
    return {
        "task": task,
        "words": (TASKS / task / "prompt.md").read_text(encoding="utf-8").splitlines()[0],
        "cassette": {"cassette_version": 1, "name": task, "model": model, "turns": played},
    }


class Played:
    def __init__(self, url: str, log: Path) -> None:
        self.url = url
        self.log = log

    def attempts(self) -> list[list[dict[str, Any]]]:
        """The requests of each attempt, in the order in which the attempts began."""
        lines = self.log.read_text(encoding="utf-8").splitlines() if self.log.exists() else []
        found: dict[int, list[dict[str, Any]]] = {}
        for line in map(json.loads, lines):
            found.setdefault(line["attempt"], []).append(line)
        return [found[number] for number in sorted(found)]


@contextmanager
def played_model(root: Path, *own: dict[str, Any]) -> Iterator[Played]:
    script, log = root / "script.json", root / "asked.jsonl"
    script.write_text(json.dumps(own or scenes(), ensure_ascii=False), encoding="utf-8")
    program = CHECKOUT / "evals" / "arena" / "played.ts"
    with subprocess.Popen(
        ["node", str(program), "--script", str(script), "--log", str(log)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as server:
        assert server.stdout is not None and server.stdin is not None
        try:
            url = server.stdout.readline().strip()
            assert url, "the played model did not start"
            yield Played(url, log)
        finally:
            server.stdin.close()


def settings(folder: Path, url: str, **more: Any) -> Path:
    server = {"id": "played", "dialect": "openai", "base_url": url}
    model = {"id": MODEL, "context_window": 64_000, "max_output_tokens": 4_096}
    models = {"default": f"played/{MODEL}", "providers": [server | {"models": [model]}]}
    folder.mkdir()
    for name, value in ({"models": models} | more).items():
        (folder / f"{name}.json").write_text(json.dumps(value), encoding="utf-8")
    return folder


def entries(**more: Any) -> list[dict[str, Any]]:
    """Both arms with one folder: a switch is on in it, and the one that has all off ignores it."""
    same = {"version": "1", "model_id": MODEL, "local": True, "settings": "settings"} | more
    return [same | {"name": name, "adapter": name} for name in ("ours", "ours-all-off")]


def a_bench(root: Path, *tasks: str) -> Bench:
    bench = Bench(root)
    shutil.rmtree(bench.suite_dir)
    for task in tasks or (MONEY, SLUG, LIMITS):
        shutil.copytree(TASKS / task, bench.suite_dir / "tasks" / task)
    return bench


def spent(requests: list[dict[str, Any]]) -> dict[str, int]:
    total: Counter[str] = Counter()
    for one in requests:
        total.update(one["counts"])
    cached = total["cached_tokens"]
    return {
        "input_uncached_tokens": total["prompt_tokens"] - cached,
        "input_cached_tokens": cached,
        "output_tokens": total["completion_tokens"],
    }


def test_both_arms_do_real_tasks_and_go_on_after_a_stop(tmp_path: Path) -> None:
    bench = a_bench(tmp_path)
    env = os.environ | {"PYTHONDONTWRITEBYTECODE": "1"}
    with played_model(tmp_path) as model:
        settings(tmp_path / "settings", model.url, flags={"tools.note": True})
        command = bench.command(*entries(), more=("--repeat", "2"))

        runner = subprocess.Popen(command, env=env)
        # In the middle of the fourth attempt, after its first answer.
        wait_for(lambda: len(model.attempts()) >= 4 or runner.poll() is not None, "four attempts")
        runner.send_signal(signal.SIGTERM)
        assert runner.wait(timeout=PATIENCE_S) == 130

        again = subprocess.run(
            command, env=env, capture_output=True, text=True, timeout=PATIENCE_S, check=False
        )
        assert again.returncode == 0, again.stderr
        attempts = model.attempts()

    ends = bench.ends()
    results = [end["result"] for end in ends]
    whole = [one for one in results if not one["interrupted"]]
    assert len(whole) == 12, bench.incidents()
    assert [one["record"]["outcome"] for one in whole] == ["solved"] * 12, bench.incidents()
    assert Counter((one["arm"], one["record"]["task_id"]) for one in whole) == {
        (arm, task): 2 for arm in ("ours", "ours-all-off") for task in (MONEY, SLUG, LIMITS)
    }
    assert len(results) == 13
    assert len(attempts) == 13
    for one, requests in zip(results, attempts, strict=True):
        record = one["record"]
        assert {request["task"] for request in requests} == {record["task_id"]}
        # The switch of the folder is there for one arm, and the other one has every switch off.
        offered = [SWITCHED_ON in request["offered"] for request in requests]
        assert set(offered) == {one["arm"] == "ours"}
        if one["interrupted"]:
            continue
        usage = record["usage"]
        assert {name: usage[name] for name in spent(requests)} == spent(requests)
        # The model works on this computer, so nobody is paid.
        assert usage["cost_usd"] in (None, 0)
        assert record["turns"] == len(requests)
        assert record["tool_errors"] == (1 if record["task_id"] == SLUG else 0)
    assert bench.report()["valid"] is True
    # No kernel, no home and no short name of a home is left.
    assert list(bench.tmp.iterdir()) == []


def test_a_command_that_needs_a_person_is_the_failure_of_the_arm(tmp_path: Path) -> None:
    """Nobody is there to say yes. The run goes on without the command, and what it leaves is
    judged like every other work: the Arena itself has no trouble with it."""
    bench = a_bench(tmp_path, MONEY)
    asks = calls(("bash", {"command": "touch billing/new.py"}), tokens=(1000, 0, 21))
    gives_up = words("Nobody said yes, so I changed nothing.", (1100, 1000, 13))
    with played_model(tmp_path, scene(MONEY, [asks, gives_up])) as model:
        settings(tmp_path / "settings", model.url)
        summary = bench.run(entries()[1])
        [requests] = model.attempts()

    [record] = [end["result"]["record"] for end in bench.ends()]
    assert record["outcome"] == "failed", bench.incidents()
    assert (record["turns"], record["tool_errors"]) == (2, 1)
    usage = record["usage"]
    assert {name: usage[name] for name in spent(requests)} == spent(requests)
    assert summary.valid is True
    assert list(bench.tmp.iterdir()) == []


def test_an_attempt_that_runs_out_of_time_has_used_nobody_knows_what(tmp_path: Path) -> None:
    """Its program is stopped before it can say what it took. That is unknown, and it is no zero:
    the model has answered once. Nothing works on after it."""
    bench = a_bench(tmp_path, MONEY)
    reads = calls(("read", {"path": "billing/money.py"}), tokens=(1000, 0, 21))
    never = words("Too late.", (1100, 1000, 13), delay_ms=600_000)
    with played_model(tmp_path, scene(MONEY, [reads, never])) as model:
        settings(tmp_path / "settings", model.url)
        summary = bench.run(entries()[0], seconds=30)
        assert len(model.attempts()) == 1

    [record] = [end["result"]["record"] for end in bench.ends()]
    assert record["outcome"] == "timeout", bench.incidents()
    assert (record["turns"], record["tool_errors"]) == (None, None)
    counted = ("input_uncached_tokens", "input_cached_tokens", "output_tokens", "cost_usd")
    assert [record["usage"][name] for name in counted] == [None] * 4
    assert summary.valid is True
    assert list(bench.tmp.iterdir()) == []


def test_the_guide_and_the_page_have_all_that_a_live_run_needs(tmp_path: Path) -> None:
    """The arms and the limits as the guide shows them, and the commands as the page and `live`
    print them. Only the places to fill in are filled in: an owner adds nothing and runs nothing
    else."""
    guide = (CHECKOUT / "docs" / "guides" / "ARENA.md").read_text(encoding="utf-8")
    [limits] = re.findall(r'`(\{"day": .*?\}\})` keeps each attempt below', guide)
    allowed = json.loads(limits)
    judged = tomllib.loads((TASKS / MONEY / "task.toml").read_text(encoding="utf-8"))
    assert allowed["month"]["max_tokens"] <= judged["token_limit"]
    shown = guide.split("### This harness as an arm")[1].split("```json")[1].split("```")[0]
    arms = tmp_path / "arms.json"
    arms.write_text(shown.replace("my-model", MODEL), encoding="utf-8")
    bench = a_bench(tmp_path, MONEY)
    bench.tmp.mkdir(exist_ok=True)
    env = os.environ | {"TMPDIR": str(bench.tmp)}
    places = {
        "evals/dev": bench.suite_dir,
        "<your arms file>": arms,
        "<dated price table>": CHECKOUT / "evals" / "dev" / "arms" / "prices.json",
        "<budget in dollars>": 1,
        "<a new folder outside the checkout>": bench.out,
    }
    command = DRY_RUN
    for place, value in places.items():
        assert place in command
        command = command.replace(place, str(value))

    def typed(line: str) -> str:
        done = subprocess.run(
            shlex.split(line),
            cwd=CHECKOUT,
            env=env,
            capture_output=True,
            text=True,
            timeout=PATIENCE_S,
            check=False,
        )
        assert done.returncode == 0, done.stdout + done.stderr
        return done.stdout

    with played_model(tmp_path) as model:
        settings(tmp_path / "my-settings", model.url, limits=allowed)
        printed = typed(command).splitlines()[-1]
        assert model.attempts() == []
        typed(printed)
        assert len(model.attempts()) == 6

    results = [end["result"] for end in bench.ends()]
    assert Counter((one["arm"], one["record"]["outcome"]) for one in results) == {
        ("ours", "solved"): 3,
        ("all-off", "solved"): 3,
    }


def refusal(bench: Bench, *given: dict[str, Any]) -> str:
    """The arms are asked, and nothing of a run begins."""
    with pytest.raises(ArenaError) as refused:
        bench.run(*given)
    assert refused.value.code == "ERR_ARM_NOT_READY"
    assert not (bench.out / "attempts.jsonl").exists()
    return refused.value.message


@pytest.mark.parametrize(
    ("change", "flags", "why"),
    [
        ({"model_id": "another"}, {}, "the arm says another, and models.json has played-model"),
        ({"local": False}, {}, 'needs "local": true'),
        ({}, {"evolve.auto": True}, "flags.json: "),
        ({}, {"tools.nothing": True}, 'there is no switch "tools.nothing"'),
        ({}, {"tools.code_mode": "yes"}, "must be true, false or a number"),
    ],
)
def test_the_real_program_says_what_is_wrong_before_the_first_attempt(
    tmp_path: Path, change: dict[str, Any], flags: dict[str, Any], why: str
) -> None:
    bench = a_bench(tmp_path)
    with played_model(tmp_path) as model:
        settings(tmp_path / "settings", model.url, flags=flags)
        said = refusal(bench, entries(**change)[0])
        assert model.attempts() == []
    assert why in said


def test_a_server_that_is_away_is_said(tmp_path: Path) -> None:
    bench = a_bench(tmp_path)
    settings(tmp_path / "settings", "http://127.0.0.1:9/v1")
    assert "http://127.0.0.1:9/v1" in refusal(bench, entries()[0])


@pytest.mark.parametrize(
    ("host", "why"),
    [
        ("localhost", "write 127.0.0.1 or [::1]"),
        ("127.0.0.2", "write 127.0.0.1 or [::1]"),
        ("127.1", "write 127.0.0.1 for this computer"),
    ],
)
def test_a_key_goes_to_this_computer_only_by_its_number(
    tmp_path: Path, host: str, why: str
) -> None:
    """The kernel sends a key to no name, because a name can lead anywhere. So the arm says that
    before the first attempt, and not each attempt after its first request."""
    bench = a_bench(tmp_path)
    with played_model(tmp_path) as model:
        folder = settings(tmp_path / "settings", model.url.replace("127.0.0.1", host))
        file = json.loads((folder / "models.json").read_text(encoding="utf-8"))
        file["providers"][0]["secret"] = "played.key"
        (folder / "models.json").write_text(json.dumps(file), encoding="utf-8")
        assert why in refusal(bench, entries()[0])


@pytest.mark.parametrize(
    ("price", "parts"),
    [
        (None, ["nobody has said what"]),
        # Whoever stores the key as often as they are told gets no further with this kernel.
        (
            PRICE,
            ["the key of played/played-model", "debug build", "cargo build --locked --release"],
        ),
    ],
)
def test_a_model_of_somebody_else_needs_its_price_and_its_key(
    tmp_path: Path, price: dict[str, Any] | None, parts: list[str]
) -> None:
    """The program is asked as the Arena does it, but always with the debug kernel, which keeps its
    keys in memory and never opens the login keychain."""
    folder = settings(tmp_path / "settings", "https://models.example/v1")
    file = json.loads((folder / "models.json").read_text(encoding="utf-8"))
    file["providers"][0]["secret"] = "played.key"
    if price is not None:
        file["providers"][0]["models"][0]["price"] = price
    (folder / "models.json").write_text(json.dumps(file), encoding="utf-8")
    [arm] = load_arms(arms_file(tmp_path / "arms.json", entries(local=False)[0]))
    folders = make_folders(tmp_path, "attempt")
    write_home(folders, arm.adapter.home_files)
    env = build_env(os.environ, root=folders.root)
    command = arm.adapter.check_command()
    assert command is not None

    said = subprocess.run(
        command,
        cwd=folders.work,
        env=env | {"HARNESS_KERNEL_BIN": str(kernel_binary(("debug",)))},
        capture_output=True,
        text=True,
        timeout=PATIENCE_S,
        check=False,
    )

    assert (said.returncode, said.stdout) == (1, "")
    assert [part for part in parts if part not in said.stderr.splitlines()[-1]] == []


def test_the_arms_have_one_program_and_one_set_of_settings(tmp_path: Path) -> None:
    settings(tmp_path / "settings", "http://127.0.0.1:9/v1")
    ours, all_off = load_arms(arms_file(tmp_path / "arms.json", *entries()))
    assert ours.adapter.settings_sha256() == all_off.adapter.settings_sha256()


def test_the_program_says_the_same_before_the_run_and_before_each_attempt(tmp_path: Path) -> None:
    """Without a model, without a kernel and without the settings, because it is asked so often."""
    with played_model(tmp_path) as model:
        settings(tmp_path / "settings", model.url)
        [arm] = load_arms(arms_file(tmp_path / "arms.json", entries()[0]))
        folders = make_folders(tmp_path, "attempt")
        env = build_env(os.environ, root=folders.root)
        write_home(folders, arm.adapter.home_files)
        commands = (arm.adapter.check_command(), arm.adapter.program_command())
        said = [
            subprocess.run(
                command,
                cwd=folders.work,
                env=env,
                capture_output=True,
                text=True,
                timeout=PATIENCE_S,
                check=True,
            ).stdout
            for command in commands
            if command is not None
        ]
    assert commands[1] == ["node", str(START), "program"]
    assert len(said) == 2 and said[0] == said[1]
    assert set(json.loads(said[0])) == {"program_sha256"}
