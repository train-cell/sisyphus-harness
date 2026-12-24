"""The generator: 20 seeds give no two equal prompts, start states or good answers, no generated
task equals a public one, private and sealed share no family, and no case is missing."""

from __future__ import annotations

import importlib
import json
import re
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from harness_eval.graders.authoring import write_task
from harness_eval.graders.grading import grade
from harness_eval.graders.last_line import judge
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.mutants import mutants_of, report
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

ROOT = Path(__file__).resolve().parents[4]
SEEDS = [b"generator-test-seed-%02d-0123456789abcdef" % number for number in range(20)]
SPLITS = ("private", "sealed")


def _load(name: str) -> ModuleType:
    folder = str(ROOT / "evals" / "generator")
    if folder not in sys.path:
        sys.path.insert(0, folder)
    return importlib.import_module(name)


gen = _load("generate")
kit = importlib.import_module("harness_eval.drafts")
private_families = _load("families_private")
COUNT = len(gen.FAMILIES["private"])  # one task of each family


def _batch(split: str) -> list[dict[str, Any]]:
    count = len(gen.FAMILIES[split])
    return [draft for seed in SEEDS for draft in gen.build_drafts(seed, count, split)]


def _tasks(tmp_path: Path, drafts: list[dict[str, Any]]) -> list[TaskSpec]:
    for draft in drafts:
        write_task(tmp_path / draft["id"], draft)
    return [load_task(tmp_path / draft["id"]) for draft in drafts]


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


@pytest.mark.parametrize("split", SPLITS)
def test_twenty_seeds_give_no_two_equal_tasks(split: str) -> None:
    drafts = _batch(split)
    for part in ("prompt", "repo", "good"):
        shown = [json.dumps(draft[part], sort_keys=True) for draft in drafts]
        assert len(set(shown)) == len(drafts) >= 20 * 5, part


@pytest.mark.parametrize("split", SPLITS)
def test_every_task_of_twenty_seeds_loads(tmp_path: Path, split: str) -> None:
    """The loader refuses, for example, two bad answers that some seed makes equal."""
    drafts = _batch(split)
    assert len(_tasks(tmp_path, drafts)) == len({draft["id"] for draft in drafts})


@pytest.mark.parametrize("split", SPLITS)
def test_no_generated_task_equals_a_public_one(split: str) -> None:
    public = _public_tasks()
    public_prompts = {prompt for prompt, _ in public}
    public_starts = [json.dumps(files, sort_keys=True) for _, files in public]
    for draft in _batch(split):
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


def test_private_and_sealed_never_share_a_family() -> None:
    """What chose a candidate must not confirm it (plan §11.2: fresh task families)."""
    private, sealed = gen.FAMILIES["private"], gen.FAMILIES["sealed"]
    assert set(private).isdisjoint(sealed)
    assert len(private) == len(set(private)) >= 9
    assert len(sealed) == len(set(sealed)) >= 4
    names = {split: {draft["family"] for draft in _batch(split)} for split in SPLITS}
    assert names["private"].isdisjoint(names["sealed"])
    assert [len(names[split]) for split in SPLITS] == [len(private), len(sealed)]


@pytest.mark.parametrize("split", SPLITS)
def test_each_split_has_every_language(split: str) -> None:
    drafts = _batch(split)
    assert {draft["code_language"] for draft in drafts} == {"python", "typescript", "rust", "none"}
    assert {draft["request_language"] for draft in drafts} == {"en", "el", "mixed"}
    code = {item["request_language"] for item in drafts if item["code_language"] != "none"}
    assert code == {"en", "el", "mixed"}


@pytest.mark.parametrize("split", SPLITS)
def test_at_least_a_third_of_each_batch_is_greek_or_mixed(split: str) -> None:
    for count in range(2, 40):
        drafts = gen.build_drafts(SEEDS[0], count, split)
        other = [draft for draft in drafts if draft["request_language"] != "en"]
        assert 3 * len(other) >= count, count


@pytest.mark.parametrize("split", SPLITS)
def test_the_language_of_a_prompt_is_the_one_it_names(split: str) -> None:
    for draft in _batch(split):
        has_greek = re.search(r"[\u0370-\u03ff\u1f00-\u1fff]", draft["prompt"]) is not None
        assert has_greek == (draft["request_language"] != "en"), draft["prompt"]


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
    generated = {draft["family"] for split in SPLITS for draft in _batch(split)}
    assert generated.isdisjoint(public_families)


@pytest.mark.parametrize(
    ("split", "name", "choices"),
    [
        ("private", "paging-fault", len(private_families.PAGING_FAULTS)),
        ("private", "slug-fault", len(private_families.SLUG_START_LINES)),
        ("private", "checksum-fault", 4),
        ("private", "wrap-fault", 4),
        ("private", "backoff-fault", len(private_families.BACKOFF_FAULTS)),
        ("sealed", "spans-fault", 4),
        ("sealed", "quiet-fault", 4),
    ],
)
def test_the_seed_reaches_every_planted_fault(split: str, name: str, choices: int) -> None:
    picks = {
        kit.pick(kit.digest(seed, "split", split).encode("utf-8"), f"{name}-0", 0, choices - 1)
        for seed in SEEDS
    }
    assert picks == set(range(choices)), f"{name}: the seeds pick only {sorted(picks)}"


@pytest.mark.parametrize("split", SPLITS)
def test_a_generated_batch_passes_its_self_test(tmp_path: Path, split: str) -> None:
    seed_file = tmp_path / "seed"
    seed_file.write_bytes(SEEDS[3])
    seed_file.chmod(0o600)
    count = len(gen.FAMILIES[split])
    assert len(gen.generate(tmp_path / "app", seed_file, split, count)) == count


@pytest.mark.parametrize("split", SPLITS)
def test_no_mutant_of_a_generated_task_goes_unnoticed(tmp_path: Path, split: str) -> None:
    """A change of the good answer that no case notices is a case that is missing. The command
    changes only the lines that differ from the start state, so here each line differs."""
    drafts = gen.build_drafts(SEEDS[5], len(gen.FAMILIES[split]), split)
    drafts = [draft for draft in drafts if draft["code_language"] != "none"]
    for draft in drafts:
        (path,) = draft["writes"]
        lines = draft["repo"][path].splitlines()
        draft["repo"][path] = "".join(f"{line} \n" for line in lines)
    code = _tasks(tmp_path, drafts)
    assert {task.code_language for task in code} == {"python", "typescript", "rust"}
    found = mutants_of(code)
    assert [report(item) for item in found if not item.passed] == []


SLUG = "  return title.toLowerCase()"
# Wrong answers of a review that the cases of an earlier version did not notice.
MISSED = {
    "a run gives more than one dash": (
        private_families.slug,
        SLUG + '.replace(/[^a-z0-9]/g, "-").replace(/^-+|-+$/g, "");',
    ),
    "digits are lost": (
        private_families.slug,
        SLUG + '.replace(/[^a-z]+/g, "-").replace(/^-+|-+$/g, "");',
    ),
    "only two symbols at the start": (
        private_families.slug,
        SLUG + '.trim().replace(/^[^a-z0-9]{1,2}/, "").replace(/[^a-z0-9]+/g, "-")'
        '.replace(/-$/, "");',
    ),
    "an underscore stays": (
        private_families.slug,
        SLUG + r'.replace(/[^\w]+/g, "-").replace(/^-+|-+$/g, "");',
    ),
    "a page that is not full is empty": (
        private_families.paging,
        "    found = items[(page - 1) * size:page * size]\n"
        "    return found if len(found) == size else []",
    ),
    "a page that is full is empty": (
        private_families.paging,
        "    found = items[(page - 1) * size:page * size]\n"
        "    return found if page * size != len(items) else []",
    ),
}


@pytest.mark.parametrize("name", MISSED)
def test_a_wrong_answer_that_a_review_got_through_fails(tmp_path: Path, name: str) -> None:
    build, body = MISSED[name]
    for number, seed in enumerate(SEEDS[:4]):
        draft = build(seed, 0)
        (task,) = _tasks(tmp_path / str(number), [draft])
        work = tmp_path / f"work{number}"
        materialize(task, task.good, work)
        code = work / task.writes[0]
        lines = code.read_text(encoding="utf-8").splitlines()
        first = next(
            place for place, line in enumerate(lines) if "slugify(" in line or "def " in line
        )
        end = ["}"] if code.suffix == ".ts" else []
        code.write_text("\n".join([*lines[: first + 1], body, *end, ""]), encoding="utf-8")
        result = grade(task, work)
        assert [item.name for item in result.checks if item.status == "fail"] == ["cases"], result


def test_a_paging_task_has_a_last_page_that_is_not_full_and_one_that_is() -> None:
    for seed in SEEDS:
        draft = private_families.paging(seed, 0)
        found = re.search(r"(\d+) items, page 4, size (\d+)", draft["cases"])
        assert found is not None
        assert int(found[1]) % int(found[2]) != 0
        assert "six items, page 3, size 2" in draft["expected"]


def test_a_path_with_a_dot_before_it_is_the_same_path() -> None:
    drafts = [draft for split in SPLITS for draft in gen.build_drafts(SEEDS[0], COUNT, split)]
    for draft in drafts:
        if draft["code_language"] != "none":
            continue
        *_, last = draft["good"]["final_text"].strip().splitlines()
        dotted = re.sub(r'"([a-z]+/)', r'"./\1', last)
        wanted = {key: tuple(values) for key, values in draft["answer"].items()}
        assert judge(wanted, last).status == "pass"
        assert judge(wanted, dotted).status == "pass", dotted


def test_only_a_folder_may_have_a_slash_behind_it() -> None:
    judged = []
    for draft in gen.build_drafts(SEEDS[0], COUNT, "private"):
        if draft["code_language"] != "none":
            continue
        *_, last = draft["good"]["final_text"].strip().splitlines()
        behind = re.sub(r'("[a-z]+/[^"]+)"', r'\1/"', last)
        wanted = {key: tuple(values) for key, values in draft["answer"].items()}
        if behind != last:
            judged.append((draft["kind"], judge(wanted, behind).status))
    assert sorted(set(judged)) == [("question", "fail"), ("same_name", "pass")]
