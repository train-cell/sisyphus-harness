"""One whole night up to a yes of the gate, with the open suites of this project and the unseen
tasks that the generator makes. It has some two thousand attempts and takes hours, so no check runs
it; a person does:

    cd python && python -m tests.harness_evolve.night.whole_night [--automatic]

The installation is a copy, with the engine, the judges and the kernel of this checkout. With
`--automatic` its Ring 0 is sealed and automatic promotion is on, there and nowhere else. The model
that works is played (`played_arm.py`), and so is the one behind the critic, which is asked by the
real command line. It says what stands in the record of the night, and it fails when a change is in
use or when a command of a person would have been needed."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

from harness_evolve.propose.writer import Model
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_evolve.night.night_support import Installation, Nights
from tests.harness_evolve.observe.evolve_support import Json, a_work
from tests.harness_evolve.propose.propose_support import Desk, measured
from tests.harness_evolve.prove.played_critic import DIGEST, MODEL, PlayedModel, played_model
from tests.harness_protocol.client_support import REPO_ROOT


def seal(root: Path) -> None:
    """As `scripts/seal_ring0.sh` writes it, for a copy that belongs to nobody."""
    spec = importlib.util.spec_from_file_location(
        "ring0", REPO_ROOT / "scripts/harness_dev/ring0.py"
    )
    assert spec is not None and spec.loader is not None
    ring0 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ring0)
    for name in ("Cargo.lock", "crates/harness-kernel/src/main.rs"):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO_ROOT / name, root / name)
    # The kernel takes no sealed checkout with a link in it. What is in this folder it leaves out.
    venv = root / ".venv"
    venv.unlink()
    venv.mkdir()
    for name in ("bin", "lib", "pyvenv.cfg"):
        (venv / name).symlink_to(REPO_ROOT / ".venv" / name)
    rules = ring0.patterns(root)
    skipped = {".venv", ".cache", "__pycache__"}
    found = {}
    for place in sorted(root.rglob("*")):
        name = place.relative_to(root).as_posix()
        if skipped.isdisjoint(place.relative_to(root).parts) and place.is_file():
            if ring0.is_ring0(name, rules) and name != "policy/RING0.sha256":
                found[name] = hashlib.sha256(place.read_bytes()).hexdigest()
    lines = "".join(f"{digest}  {name}\n" for name, digest in found.items())
    (root / "policy/RING0.sha256").write_text(lines, encoding="utf-8")


def with_critic(nights: Nights, model: PlayedModel) -> Json:
    """The critic that the lasting program would give: the command line of this harness."""
    home = nights.desk.home
    known = {"id": MODEL, "context_window": 128_000}
    provider: Json = {"id": "here", "dialect": "openai", "base_url": f"{model.url}/v1"}
    (home / "config").mkdir(mode=0o700, exist_ok=True)
    text = json.dumps({"providers": [provider | {"models": [known]}]})
    (home / "config" / "models.json").write_text(text, encoding="utf-8")
    node = shutil.which("node")
    assert node is not None
    words = [node, str(REPO_ROOT / "packages/cli/src/bin.ts"), "evolve", "critic"]
    command = [*words, "--model", f"here/{MODEL}", "--json"]
    return {"command": command, "model": f"here/{MODEL}", "most_usd": None}


def main(is_automatic: bool) -> int:
    folder = Path(tempfile.mkdtemp(prefix="whole-night-")).resolve()
    tree = Installation(folder / "tree", is_whole=True)
    if is_automatic:
        seal(tree.root)
    os.environ["HARNESS_KERNEL_BIN"] = str(tree.kernel())
    for work in a_work():
        work.switch(OBSERVE)
        work.switch(PROPOSE)
        desk = Desk(work)
        desk.switches(True, True)
        if is_automatic:
            desk.owner.call("guards.set_autopromote", {"enabled": True})
        nights = Nights(desk, tree, folder)
        nights.does(cured_from=0.9)
        nights.went_wrong()
        os.environ["APP_HOME"] = str(desk.home)
        began = time.monotonic()
        with played_model() as model:
            verdict = {"may_be_used": True, "why": "δεν βρήκα κάτι"}
            model.answer = json.dumps({"A": verdict, "B": verdict})
            measured(desk, Model("here", MODEL, DIGEST, "Q4_K_M"), "critic", (12, 12, 12))
            hands = nights.hands(nights.hand(critic=with_critic(nights, model)))
            night = nights.started("--hands", str(hands))
            out, problem = night.communicate()
            assert night.returncode == 0, problem
            told = json.loads(out)
            asked = len(model.asked)
        [candidate] = desk.candidates()
        shown = {
            "night": told,
            "minutes": round((time.monotonic() - began) / 60, 1),
            "arm_started": nights.requests(),
            "critic_asked": asked,
            "status": candidate["candidate"]["status"],
            "in_use": nights.in_use(),
        }
        print(json.dumps(shown, ensure_ascii=False, indent=2), flush=True)
        assert told["code"] == ("by_itself" if is_automatic else "accepted")
        assert set(nights.in_use().values()) == {None}
    shutil.rmtree(folder)
    return 0


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("--automatic", action="store_true")
    sys.exit(main(options.parse_args().automatic))
