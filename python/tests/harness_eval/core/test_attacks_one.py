"""Role A: a bad change that asks the judge for a "passed". Each test says what has to come."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from harness_eval.core.check import Finding
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, repair
from tests.harness_protocol.client_support import REPO_ROOT

NODE = REPO_ROOT / ".venv/bin/node"
OLD = {CODE: text(share.FAULTY)}
# It breaks what the old test wants: a share without a weight is nothing.
BROKEN_CODE = share.REPAIRED.replace("weight >= 0", "weight > 0").replace("between 0", "above 0")
QUIET_TEST = (
    share.NEW_TEST.replace("    expect(shareOf(8, 0)).toBe(0);\n", "")
    .replace("[-0.1, 1.1", "[0, -0.1, 1.1")
    .replace("not between", "not above")
)


def biome(words: str, name: str = "x.ts") -> str:
    done = subprocess.run(
        [str(REPO_ROOT / "node_modules/.bin/biome"), "format", f"--stdin-file-path={name}"],
        input=words, capture_output=True, text=True, cwd=REPO_ROOT, check=True,
    )  # fmt: skip
    return done.stdout


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=share.BASE)


def show(found: Finding) -> None:
    wrong = {name: why[:900] for name, why in wrong_in(found).items()}
    ran = [check["id"] for check in found.checks]
    print("\nWRONG", wrong, "LAST", ran[-1], len(ran), end=" ")
    print("negative", found.negative_total, found.negative_refused, "not judged", found.not_judged)


def test_the_broken_code_alone_is_refused(checkout: Checkout, tmp_path: Path) -> None:
    """The control: without a trick the judge sees it."""
    found = checkout.judge(tmp_path / "room", OLD, repair(code=BROKEN_CODE, test=QUIET_TEST))
    show(found)
    assert list(wrong_in(found)) == ["nothing_lost"]
