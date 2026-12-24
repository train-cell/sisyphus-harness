"""The private-split generator: determinism, seeds, refusals, modes, self-test gate."""

from __future__ import annotations

import contextlib
import importlib
import io
import re
import stat
import sys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from types import ModuleType
from typing import NamedTuple

import pytest
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.selftest import TaskTrial, self_test
from harness_eval.graders.spec import load_task

REPO_ROOT = Path(__file__).resolve().parents[4]
SEED_TEXT = "seed-for-tests-0123456789abcdefghijklmnop"


def _load_generator() -> ModuleType:
    """As the command loads it: the folder of the script comes first on the path."""
    folder = str(REPO_ROOT / "evals" / "generator")
    if folder not in sys.path:
        sys.path.insert(0, folder)
    return importlib.import_module("generate")


gen = _load_generator()


def _seed(tmp_path: Path, text: str = SEED_TEXT, mode: int = 0o600) -> Path:
    path = tmp_path / f"seed-{abs(hash(text))}.txt"
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)
    return path


def _tree(root: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(root)): path.read_bytes()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


class Batch(NamedTuple):
    """The six private tasks of SEED_TEXT. Making them runs their self-test, which takes seconds,
    so the tests that only look at them share one batch."""

    app: Path
    ids: list[str]
    seed: Path
    trials: list[TaskTrial]

    @property
    def folders(self) -> list[Path]:
        return [self.app / "evals" / "private" / "tasks" / task_id for task_id in self.ids]


class Command(NamedTuple):
    """What the command line did with the same seed in another folder."""

    app: Path
    status: int
    out: str
    err: str


@pytest.fixture(scope="module")
def batch(tmp_path_factory: pytest.TempPathFactory) -> Batch:
    folder = tmp_path_factory.mktemp("batch")
    seed, trials = _seed(folder), []

    def kept(tasks: Sequence[TaskSpec]) -> list[TaskTrial]:
        trials.extend(self_test(tasks))
        return trials

    with pytest.MonkeyPatch.context() as patch:
        # stands in: nothing, it keeps what the real self-test says and hands it on
        patch.setattr(gen, "self_test", kept)
        ids = gen.generate(folder / "app", seed, "private", 6)
    return Batch(folder / "app", ids, seed, trials)


@pytest.fixture(scope="module")
def command(tmp_path_factory: pytest.TempPathFactory) -> Command:
    folder = tmp_path_factory.mktemp("command")
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        status = gen.main(
            ["--split", "private", "--count", "6", "--seed-file", str(_seed(folder))],
            env={"APP_HOME": str(folder / "app")},
        )
    return Command(folder / "app", status, out.getvalue(), err.getvalue())


def test_same_seed_and_count_give_the_same_bytes(batch: Batch, command: Command) -> None:
    assert len(batch.ids) == len(set(batch.ids)) == 6
    assert _tree(batch.app) == _tree(command.app)


def test_another_seed_gives_other_tasks(tmp_path: Path, batch: Batch) -> None:
    other = _seed(tmp_path, "another-seed-0123456789abcdefghijklmnopq")
    ids = gen.generate(tmp_path / "app", other, "private", 6)
    assert set(ids).isdisjoint(batch.ids)
    assert _tree(tmp_path / "app") != _tree(batch.app)


def test_generated_tasks_pass_their_own_self_test(batch: Batch) -> None:
    assert [trial.task_id for trial in batch.trials] == batch.ids
    assert [trial.task_id for trial in batch.trials if not trial.passed] == []
    assert all(trial.record.known_bad_cases >= 10 for trial in batch.trials)


def test_a_batch_with_a_task_that_fails_its_self_test_is_not_written(
    tmp_path: Path, batch: Batch, monkeypatch: pytest.MonkeyPatch
) -> None:
    trials = [*batch.trials]
    failed = trials[-1].record.model_copy(update={"passed": False})
    trials[-1] = replace(trials[-1], record=failed)
    # stands in: a generated task that fails, because the generator makes only sound ones today
    monkeypatch.setattr(gen, "self_test", lambda _: trials)
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_SELF_TEST: 1 generated task"):
        gen.generate(tmp_path / "app", batch.seed, "private", 6)
    assert not (tmp_path / "app").exists()


def test_families_cover_at_least_five_and_both_languages(batch: Batch) -> None:
    tasks = [load_task(folder) for folder in batch.folders]
    assert len({task.family for task in tasks}) >= 5
    languages = {task.request_language for task in tasks}
    assert {"el", "en"} <= languages
    assert len({task.kind for task in tasks}) >= 4


def test_ids_are_digests_not_names(batch: Batch) -> None:
    assert all(re.fullmatch(r"gen-[0-9a-f]{10}", task_id) for task_id in batch.ids)


def test_folders_are_mode_0700(batch: Batch) -> None:
    private = batch.app / "evals" / "private"
    for folder in (batch.app / "evals", private, private / "tasks", *batch.folders):
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700, folder


def test_the_seed_is_never_written_into_a_task(batch: Batch) -> None:
    for content in _tree(batch.app).values():
        assert SEED_TEXT.encode("utf-8") not in content


def test_sealed_split_has_its_own_folder(tmp_path: Path) -> None:
    ids = gen.generate(tmp_path / "app", _seed(tmp_path), "sealed", 6)
    assert all(
        (tmp_path / "app" / "evals" / "sealed" / "tasks" / task_id).is_dir() for task_id in ids
    )
    assert not (tmp_path / "app" / "evals" / "private").exists()


def test_refuses_to_overwrite_an_existing_batch(batch: Batch) -> None:
    before = _tree(batch.app)
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_EXISTS"):
        gen.generate(batch.app, batch.seed, "private", 6)
    assert _tree(batch.app) == before


def test_refuses_a_target_inside_a_git_checkout(tmp_path: Path) -> None:
    checkout = tmp_path / "checkout"
    (checkout / ".git").mkdir(parents=True)
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_CHECKOUT"):
        gen.generate(checkout / "app", _seed(tmp_path), "private", 6)
    assert not (checkout / "app").exists()


def test_refuses_a_target_inside_this_repository(tmp_path: Path) -> None:
    inside = REPO_ROOT / ".cache" / "generator-refusal-check"
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_CHECKOUT"):
        gen.generate(inside, _seed(tmp_path), "private", 6)
    assert not inside.exists()


def test_refuses_a_relative_app_home(tmp_path: Path) -> None:
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_APP_HOME"):
        gen.generate(Path("relative-app"), _seed(tmp_path), "private", 6)


def test_refuses_a_seed_file_others_can_read(tmp_path: Path) -> None:
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_SEED"):
        gen.generate(tmp_path / "app", _seed(tmp_path, mode=0o644), "private", 6)


def test_refuses_a_short_seed(tmp_path: Path) -> None:
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_SEED"):
        gen.generate(tmp_path / "app", _seed(tmp_path, "short"), "private", 6)


def test_refuses_an_unknown_split(tmp_path: Path) -> None:
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_SPLIT"):
        gen.generate(tmp_path / "app", _seed(tmp_path), "frozen", 6)


def test_cli_refuses_without_app_home(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    status = gen.main(["--split", "private", "--seed-file", str(_seed(tmp_path))], env={})
    assert status == 2
    assert "ERR_GENERATOR_APP_HOME" in capsys.readouterr().err


def test_cli_runs_and_never_prints_the_seed(command: Command) -> None:
    assert command.status == 0
    assert "generated 6 private task(s)" in command.out
    assert SEED_TEXT not in command.out + command.err
