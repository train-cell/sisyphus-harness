"""No case of a generated task is missing: a change of any line of a good answer is noticed."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.authoring import write_task
from harness_eval.graders.mutants import mutants_of, report
from harness_eval.graders.spec import load_task

ROOT = Path(__file__).resolve().parents[4]
SEED = b"generator-test-seed-05-0123456789abcdef"

sys.path.insert(0, str(ROOT / "evals" / "generator"))
gen = importlib.import_module("generate")


def _touched(draft: dict[str, Any]) -> dict[str, Any]:
    """The command changes only lines that differ from the start state, so here every line does."""
    repo = dict(draft["repo"])
    for path in draft["writes"]:
        if path in repo:
            repo[path] = "".join(f"{line} \n" for line in repo[path].splitlines())
    return {**draft, "repo": repo}


@pytest.mark.parametrize("language", ["python", "typescript", "rust"])
@pytest.mark.parametrize("split", ["private", "sealed"])
def test_no_change_of_a_good_answer_goes_unnoticed(
    tmp_path: Path, split: str, language: str
) -> None:
    drafts = gen.build_drafts(SEED, len(gen.FAMILIES[split]), split)
    drafts = [_touched(draft) for draft in drafts if draft["code_language"] == language]
    assert drafts
    for draft in drafts:
        write_task(tmp_path / draft["id"], draft)
    found = mutants_of([load_task(tmp_path / draft["id"]) for draft in drafts])
    names = {draft["id"]: draft["family"] for draft in drafts}
    assert [(names[item.task_id], report(item)) for item in found if not item.passed] == []
    assert all(item.changes > 0 for item in found)
