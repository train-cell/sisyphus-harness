"""The private generator: 20 seeds give no two equal prompts, start states or good answers,
no generated task equals a public one, and private and sealed share no task."""

from __future__ import annotations

import importlib.util
import json
import re
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from harness_eval.graders.last_line import judge

ROOT = Path(__file__).resolve().parents[4]
GENERATOR = ROOT / "evals" / "generator" / "generate.py"
SEEDS = [b"generator-test-seed-%02d-0123456789abcdef" % number for number in range(20)]
COUNT = 7  # one task of each of the seven families per seed


def _load_generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_variety", GENERATOR)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gen = _load_generator()


def _batch(split: str) -> list[dict[str, Any]]:
    return [draft for seed in SEEDS for draft in gen.build_drafts(seed, COUNT, split)]


def _public_tasks() -> list[tuple[str, dict[str, str]]]:
    """Every public task as (prompt, {file: text}) of its start state."""
    found = []
    for folder in sorted((ROOT / "evals").glob("*/tasks/*")):
        if not (folder / "prompt.md").is_file():
            continue
        repo = folder / "repo"
        files = {}
        if repo.is_dir():
            for path in sorted(repo.rglob("*")):
                if path.is_file():
                    files[str(path.relative_to(repo))] = path.read_text(encoding="utf-8")
        found.append(((folder / "prompt.md").read_text(encoding="utf-8"), files))
    return found


def test_twenty_seeds_give_no_two_equal_prompts() -> None:
    prompts = [draft["prompt"] for draft in _batch("private")]
    assert len(prompts) == 20 * COUNT
    assert len(set(prompts)) == len(prompts)


def test_twenty_seeds_give_no_two_equal_start_states() -> None:
    starts = [json.dumps(draft["repo"], sort_keys=True) for draft in _batch("private")]
    assert len(set(starts)) == len(starts)


def test_twenty_seeds_give_no_two_equal_good_answers() -> None:
    goods = [json.dumps(draft["good"], sort_keys=True) for draft in _batch("private")]
    assert len(set(goods)) == len(goods)


def test_no_generated_task_equals_a_public_one() -> None:
    public = _public_tasks()
    public_prompts = {prompt for prompt, _ in public}
    public_starts = [json.dumps(files, sort_keys=True) for _, files in public]
    for draft in _batch("private"):
        assert draft["prompt"] not in public_prompts
        assert json.dumps(draft["repo"], sort_keys=True) not in public_starts


def test_private_and_sealed_share_no_task() -> None:
    private = _batch("private")
    sealed = _batch("sealed")
    assert {d["id"] for d in private}.isdisjoint({d["id"] for d in sealed})
    assert {d["prompt"] for d in private}.isdisjoint({d["prompt"] for d in sealed})
    assert {json.dumps(d["repo"], sort_keys=True) for d in private}.isdisjoint(
        {json.dumps(d["repo"], sort_keys=True) for d in sealed}
    )


def test_the_split_is_part_of_the_digest_for_the_same_seed() -> None:
    seed = SEEDS[0]
    assert {d["id"] for d in gen.build_drafts(seed, COUNT, "private")}.isdisjoint(
        {d["id"] for d in gen.build_drafts(seed, COUNT, "sealed")}
    )


def test_families_are_not_in_dev_or_frozen() -> None:
    public_families = set()
    for path in (ROOT / "evals").glob("*/tasks/*/task.toml"):
        if path.parts[-4] in ("dev", "frozen"):
            public_families.add(tomllib.loads(path.read_text(encoding="utf-8")).get("family"))
    generated = {draft["family"] for draft in _batch("private")}
    assert len(generated) >= 5
    assert generated.isdisjoint(public_families)


def test_families_cover_both_languages() -> None:
    drafts = _batch("private")
    assert {draft["code_language"] for draft in drafts} >= {"python", "typescript", "rust", "none"}
    assert {draft["request_language"] for draft in drafts} >= {"en", "el"}


@pytest.mark.parametrize(
    "name, choices",
    [
        ("paging-fault", len(gen.PAGING_FAULTS)),
        ("slug-fault", len(gen.SLUG_START_LINES)),
        ("checksum-fault", 4),
        ("wrap-fault", 4),
    ],
)
def test_the_seed_reaches_every_planted_fault(name: str, choices: int) -> None:
    family = name.split("-")[0]
    picks = {
        gen._pick(
            gen._digest(seed, "split", "private").encode("utf-8"), f"{name}-0", 0, choices - 1
        )
        for seed in SEEDS
    }
    assert picks == set(range(choices)), f"{family}: the seeds pick only {sorted(picks)}"


def test_a_generated_batch_passes_its_self_test(tmp_path: Path) -> None:
    seed_file = tmp_path / "seed"
    seed_file.write_bytes(SEEDS[3])
    seed_file.chmod(0o600)
    ids = gen.generate(tmp_path / "app", seed_file, "private", COUNT)
    assert len(ids) == COUNT


def test_a_path_with_a_dot_before_it_is_the_same_path() -> None:
    for draft in gen.build_drafts(SEEDS[0], COUNT):
        if draft["code_language"] != "none":
            continue
        *_, last = draft["good"]["final_text"].strip().splitlines()
        dotted = re.sub(r'"([a-z]+/)', r'"./\1', last)
        wanted = {key: tuple(values) for key, values in draft["answer"].items()}
        assert judge(wanted, last).status == "pass"
        assert judge(wanted, dotted).status == "pass", dotted
