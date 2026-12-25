"""The program as it is and as it would be, beside each other (plan §10.8 step 8)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_evolve.core.tried import CoreTried
from harness_evolve.errors import EvolveFailure
from harness_evolve.prove import PLACE
from harness_evolve.prove.arm import Places, below
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, shared_cache
from tests.harness_evolve.core.core_bench import small_checkout
from tests.harness_protocol.client_support import REPO_ROOT

PART = "core.packages.context"
NODE = REPO_ROOT / ".venv/bin/node"
ASKS = (
    f"import {{ shareOf }} from '{PLACE}/{share.CODE}'; console.log(shareOf(10, 0.25), import.meta)"
)
ARM = {
    "name": "now",
    "version": "played-1",
    "adapter": "generic",
    "command": [str(NODE), "--input-type=module", "-e", ASKS],
    "stdin": "prompt",
    "usage_dialect": "openai_responses",
    "model_id": "local/small",
    "local": True,
}


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return small_checkout(tmp_path_factory.mktemp("tried") / "installation")


def test_each_arm_is_the_whole_program_and_only_the_change_differs(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(checkout.kernel))
    assert shared_cache().is_dir()
    old = below(PART, {share.CODE: share.FAULTY.encode()})
    files = {share.CODE: share.REPAIRED.encode(), share.MORE: share.NEW_TEST.encode()}
    new = below(PART, files)
    folder = tmp_path / "trial"
    folder.mkdir()
    places = Places.of(folder)
    tried = CoreTried(ARM, checkout=checkout.root)
    try:
        places.open(old, new)
        tried.prepare(folder, places, old, new)
        arms = tried.arms(folder, places, dict.fromkeys(("baseline", "baseline-again"), "a" * 64)
                          | {"candidate": "b" * 64})  # fmt: skip
        commands = [arm.adapter.command("") for arm in arms]
        said = [
            subprocess.run(words, capture_output=True, text=True, check=True).stdout
            for words in commands
        ]
        assert [one.split()[0] for one in said] == ["3", "3", "2"]
        trees = [Path(tried.where(place)) for place in (places.old, places.new)]
        for tree in trees:
            # What the change is measured with is not there, and no history either.
            assert not (tree / "evals/frozen").exists()
            assert not (tree / "evals/dev").exists()
            assert not (tree / ".git").exists()
        with pytest.raises(PermissionError):
            list(Path(places.root).iterdir())
        tried.check(places, old, new)

        # The program moves on, and somebody has emptied the temporary folder: the same two again.
        checkout.write(share.CODE, share.FAULTY + "// αργότερα\n")
        checkout.commit()
        remove_tree(Path(places.root))
        places.open(old, new)
        tried.prepare(folder, places, old, new)
        assert (trees[0] / share.CODE).read_text(encoding="utf-8") == share.FAULTY
        assert (trees[1] / share.CODE).read_text(encoding="utf-8") == share.REPAIRED
        tried.check(places, old, new)

        (trees[0] / "packages/context/src/slots/late.ts").write_text("export {};\n")
        with pytest.raises(EvolveFailure, match="ERR_ARM_WROTE"):
            tried.check(places, old, new)
    finally:
        places.close()
    assert not Path(places.root).exists()
