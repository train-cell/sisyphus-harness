"""The private-split generator: determinism, seeds, refusals, modes, self-test gate."""

from __future__ import annotations

import importlib.util
import re
import stat
import sys
from pathlib import Path
from types import ModuleType

import pytest
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import load_task

REPO_ROOT = Path(__file__).resolve().parents[4]
SEED_TEXT = "seed-for-tests-0123456789abcdefghijklmnop"


def _load_generator() -> ModuleType:
    path = REPO_ROOT / "evals" / "generator" / "generate.py"
    spec = importlib.util.spec_from_file_location("generate_under_test", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["generate_under_test"] = module
    spec.loader.exec_module(module)
    return module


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


@pytest.fixture
def app_home(tmp_path: Path) -> Path:
    return tmp_path / "app"


def test_same_seed_and_count_give_the_same_bytes(tmp_path: Path) -> None:
    seed = _seed(tmp_path)
    first = tmp_path / "first"
    second = tmp_path / "second"
    ids_one = gen.generate(first, seed, "private", 6)
    ids_two = gen.generate(second, seed, "private", 6)
    assert ids_one == ids_two
    assert _tree(first) == _tree(second)


def test_another_seed_gives_other_tasks(tmp_path: Path) -> None:
    ids_a = gen.generate(tmp_path / "a", _seed(tmp_path, SEED_TEXT), "private", 6)
    other = _seed(tmp_path, "another-seed-0123456789abcdefghijklmnopq")
    ids_b = gen.generate(tmp_path / "b", other, "private", 6)
    assert set(ids_a).isdisjoint(ids_b)
    assert _tree(tmp_path / "a") != _tree(tmp_path / "b")


def test_generated_tasks_pass_their_own_self_test(tmp_path: Path) -> None:
    ids = gen.generate(tmp_path / "app", _seed(tmp_path), "private", 6)
    tasks = [
        load_task(tmp_path / "app" / "evals" / "private" / "tasks" / task_id) for task_id in ids
    ]
    trials = self_test(tasks)
    assert [trial.task_id for trial in trials if not trial.passed] == []
    assert all(trial.passed for trial in trials)


def test_families_cover_at_least_five_and_both_languages(tmp_path: Path) -> None:
    ids = gen.generate(tmp_path / "app", _seed(tmp_path), "private", 6)
    tasks = [
        load_task(tmp_path / "app" / "evals" / "private" / "tasks" / task_id) for task_id in ids
    ]
    assert len({task.family for task in tasks}) >= 5
    languages = {task.request_language for task in tasks}
    assert {"el", "en"} <= languages
    assert len({task.kind for task in tasks}) >= 4


def test_ids_are_digests_not_names(tmp_path: Path) -> None:
    ids = gen.generate(tmp_path / "app", _seed(tmp_path), "private", 6)
    assert all(re.fullmatch(r"gen-[0-9a-f]{10}", task_id) for task_id in ids)


def test_folders_are_mode_0700(tmp_path: Path, app_home: Path) -> None:
    ids = gen.generate(app_home, _seed(tmp_path), "private", 6)
    folders = [
        app_home / "evals",
        app_home / "evals" / "private",
        app_home / "evals" / "private" / "tasks",
    ]
    folders += [app_home / "evals" / "private" / "tasks" / task_id for task_id in ids]
    for folder in folders:
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700, folder


def test_the_seed_is_never_written_into_a_task(tmp_path: Path) -> None:
    gen.generate(tmp_path / "app", _seed(tmp_path), "private", 6)
    for content in _tree(tmp_path / "app").values():
        assert SEED_TEXT.encode("utf-8") not in content


def test_sealed_split_has_its_own_folder(tmp_path: Path) -> None:
    ids = gen.generate(tmp_path / "app", _seed(tmp_path), "sealed", 6)
    assert all(
        (tmp_path / "app" / "evals" / "sealed" / "tasks" / task_id).is_dir() for task_id in ids
    )
    assert not (tmp_path / "app" / "evals" / "private").exists()


def test_refuses_to_overwrite_an_existing_batch(tmp_path: Path) -> None:
    seed = _seed(tmp_path)
    gen.generate(tmp_path / "app", seed, "private", 6)
    with pytest.raises(gen.GenerateError, match="ERR_GENERATOR_EXISTS"):
        gen.generate(tmp_path / "app", seed, "private", 6)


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


def test_cli_runs_and_never_prints_the_seed(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    status = gen.main(
        ["--split", "private", "--count", "6", "--seed-file", str(_seed(tmp_path))],
        env={"APP_HOME": str(tmp_path / "app")},
    )
    out = capsys.readouterr()
    assert status == 0
    assert "generated 6 private task(s)" in out.out
    assert SEED_TEXT not in out.out + out.err
