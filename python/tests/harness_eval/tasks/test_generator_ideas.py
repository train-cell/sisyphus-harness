"""No two families of the generator are the same work with other names, and none of them is one that
somebody has seen: the open suites, the exercises that measure a model, and the examples that a
change is made with."""

from __future__ import annotations

import importlib
import re
import sys
import tempfile
from collections import Counter
from collections.abc import Iterable
from functools import cache
from itertools import combinations, product
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from harness_eval.ability import families as ability
from harness_eval.graders.authoring import write_task
from harness_eval.graders.model import words
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from harness_evolve.observe import examples

ROOT = Path(__file__).resolve().parents[4]
SPLITS = ("private", "sealed")
SEEDS = [b"generator-test-seed-%02d-0123456789abcdef" % number for number in range(2)]

sys.path.insert(0, str(ROOT / "evals" / "generator"))
gen = importlib.import_module("generate")
LISTS = {
    "private": importlib.import_module("families_private").PRIVATE,
    "sealed": importlib.import_module("families_sealed").SEALED,
}
NAMES = {split: {family.name for family in LISTS[split]} for split in SPLITS}
EVERY = [family for split in SPLITS for family in LISTS[split]]
# Above these two families are the same work. One family with two seeds is far above them.
MOST_ALIKE = {"prompt": 0.35, "code": 0.45}


class Work(NamedTuple):
    """What a model reads of a task, and the code of the good answer."""

    family: str
    prompt: str
    code: str


def _work(folder: Path) -> Work:
    task = load_task(folder)
    with tempfile.TemporaryDirectory() as tmp:
        done = Path(tmp) / "work"
        materialize(task, task.good, done)
        code = "\n".join((done / path).read_text(encoding="utf-8") for path in task.writes)
    return Work(task.family, task.prompt, code)


def _written(drafts: Iterable[dict[str, Any]]) -> list[Work]:
    found = []
    for draft in drafts:
        with tempfile.TemporaryDirectory() as tmp:
            write_task(Path(tmp) / draft["id"], draft)
            found.append(_work(Path(tmp) / draft["id"]))
    return found


@cache
def _drafts(number: int) -> list[dict[str, Any]]:
    """One task of each family, in the order of EVERY."""
    return [
        draft
        for split in SPLITS
        for draft in gen.build_drafts(SEEDS[number], len(LISTS[split]), split)
    ]


@cache
def _ours(number: int) -> list[Work]:
    return _written(_drafts(number))


def _open_tasks() -> list[Work]:
    return [_work(path.parent) for path in sorted((ROOT / "evals").glob("*/tasks/*/task.toml"))]


def _exercises() -> list[Work]:
    return _written(
        [
            {**ability.exercise(SEEDS[0], name, index), "family": name.replace("_", "-")}
            for name in ability.FAMILIES
            for index in range(8)
        ]
    )


def _examples() -> list[Work]:
    return _written(
        [
            draft
            for cause in examples.FAMILIES
            for draft in examples.drafts_for(examples.About("one", cause, None, None))
        ]
    )


# ---------- what a prompt and a program look like without their names and numbers ----------

QUOTED = re.compile(r"`[^`]*`|«[^»]*»|\"[^\"\n]*\"|'[^'\n]*'|[\w./-]*[/_.]\w[\w./-]*|\d+")
PIECE = re.compile(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`[^`]*`|\d+|\w+|[^\w\s]")
WORDS = words(
    "if elif else for while in not and or return def class with try except finally raise yield "
    "lambda import from as None True False const let function export async await new throw catch "
    "null undefined of typeof fn pub impl match struct enum use mod mut Some Ok Err self Self "
    "sorted sort map filter len length split join strip trim replace append push get min max sum "
    "chars iter collect int str list dict set String Vec Option Result Map Set Promise"
)


def _shape_of_prompt(work: Work) -> set[tuple[str, ...]]:
    """Without the sentences about the JSON line at the end, which are the same everywhere."""
    text = re.sub(r"[^.\n]*\bJSON\b[\s\S]*", " ", work.prompt)
    said = re.findall(r"\w+", QUOTED.sub(" ", text).lower())
    return set(zip(said, said[1:], said[2:], strict=False))


def _shape_of_code(work: Work) -> set[tuple[str, ...]]:
    pieces = []
    for piece in PIECE.findall(re.sub(r'"""[\s\S]*?"""|//.*|#.*', "", work.code)):
        is_name = re.fullmatch(r"[^\W\d]\w*", piece) and piece not in WORDS
        is_text = piece[0] in "\"'`" and len(piece) > 1
        pieces.append("name" if is_name else "text" if is_text else piece)
    return {tuple(pieces[at : at + 6]) for at in range(len(pieces) - 5)}


SHAPES = {"prompt": _shape_of_prompt, "code": _shape_of_code}


def _alike(one: set[tuple[str, ...]], other: set[tuple[str, ...]]) -> float:
    """What both have, as a part of what one of them has on average."""
    return 2 * len(one & other) / (len(one) + len(other)) if one and other else 0.0


def _too_alike(pairs: Iterable[tuple[Work, Work]]) -> list[tuple[str, str, str, float]]:
    """The pairs that are the same work, each with the part that shows it."""
    shape = cache(lambda part, work: SHAPES[part](work))
    found = []
    for one, other in pairs:
        for part, most in MOST_ALIKE.items():
            share = _alike(shape(part, one), shape(part, other))
            if share > most:
                found.append((part, one.family, other.family, round(share, 2)))
    return found


def test_every_family_has_one_name_and_one_sentence_of_its_own() -> None:
    for number in (0, 1):
        assert [draft["family"] for draft in _drafts(number)] == [family.name for family in EVERY]
    assert len({family.name for family in EVERY}) == len(EVERY)
    ideas = [family.idea for family in EVERY]
    assert len(set(ideas)) == len(ideas)
    assert all(re.fullmatch(r"[A-Z][^.]{20,110}\.", idea) for idea in ideas)
    assert len({family.build for family in EVERY}) == len(EVERY)


def test_no_two_families_are_the_same_work() -> None:
    assert _too_alike(combinations(_ours(0), 2)) == []


def test_the_same_work_with_other_names_is_seen() -> None:
    """The measure itself: a family with another seed is above what two families may share."""
    pairs = zip(_ours(0), _ours(1), strict=True)
    assert [one.family for one, other in pairs if not _too_alike([(one, other)])] == []


@pytest.mark.parametrize("seen", [_open_tasks, _exercises, _examples])
def test_no_family_is_one_that_somebody_has_seen(seen: Any) -> None:
    others = seen()
    assert others
    assert {work.family for work in others}.isdisjoint(family.name for family in EVERY)
    assert _too_alike(product(_ours(0), others)) == []


def test_there_are_enough_families_and_a_batch_has_each_only_once() -> None:
    for split, count in (("private", 80), ("sealed", 12)):
        drafts = gen.build_drafts(SEEDS[1], count, split)
        assert len({draft["family"] for draft in drafts}) == count
        assert [draft["family"] for draft in drafts] == [f.name for f in LISTS[split][:count]]


def test_the_families_spread_over_languages_and_kinds() -> None:
    kinds = {
        "bug_fix", "small_feature", "refactor", "question", "missing_input", "read_only",
        "same_name",
    }  # fmt: skip
    private = [draft for draft in _drafts(0) if draft["family"] in NAMES["private"]]
    assert {draft["kind"] for draft in private} == kinds
    count = Counter(draft["code_language"] for draft in private)
    assert set(count) == {"python", "typescript", "rust", "none"}
    assert min(count.values()) >= 15
    assert sum(len(draft["writes"]) > 1 for draft in private) >= 8
