"""The flags the lab may try, written out by name and compared with the program (plan §10.2, H11
points 1 and 2). The names do not come from the stored rows: a fresh home has none."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from harness_evolve.flaglab.catalogue import NOT_SWITCH, NOT_TRIED, TRIED, read
from harness_evolve.switches import PROPOSE
from tests.harness_evolve.flaglab.flaglab_support import MODEL, Json, Scene

# python/tests/harness_evolve/flaglab/test_catalogue.py → the repository root
REPO = Path(__file__).resolve().parents[4]
PROGRAM = REPO / "packages" / "cli"


def program_flags() -> dict[str, str]:
    """Every flag of the program and its kind, as `KNOWN_FLAGS` of packages/cli/src/work/flags.ts
    has them. Node reads the TypeScript itself, so no copy of the list is kept here."""
    script = (
        'import("./src/work/flags.ts").then((m) => console.log(JSON.stringify('
        "m.KNOWN_FLAGS.map((f) => [f.flag_id, f.off.kind]))))"
    )
    done = subprocess.run(
        ["node", "-e", script], cwd=PROGRAM, capture_output=True, text=True, check=True
    )
    return {name: kind for name, kind in json.loads(done.stdout)}


def store(scene: Scene, flag: str, model: str, on: bool) -> None:
    """The owner stores a switch for a model, or for every model when `model` is "*"."""
    params: Json = {
        "flag_id": flag,
        "model_id": model,
        "value": {"kind": "switch", "value": on},
        "default_value": {"kind": "switch", "value": False},
        "proven_benefit": False,
    }
    scene.kernel.owner.call("flags.set", params)


def test_the_lab_decides_about_every_flag_of_the_program() -> None:
    known = program_flags()
    decided = set(TRIED) | set(NOT_TRIED)
    assert decided == set(known), (
        f"not decided by the lab: {sorted(set(known) - decided)}; "
        f"not in the program: {sorted(decided - set(known))}"
    )
    assert not set(TRIED) & set(NOT_TRIED)


def test_a_flag_that_is_not_a_switch_is_listed_and_never_searched() -> None:
    known = program_flags()
    not_switch = {name for name in TRIED if known[name] != "switch"}
    assert not_switch == set(NOT_SWITCH)


def test_the_lab_never_tries_its_own_switches_or_the_hooks() -> None:
    assert PROPOSE in NOT_TRIED
    assert "hooks.enabled" in NOT_TRIED
    assert "orchestration.external" in NOT_TRIED


def test_a_fresh_home_still_has_every_switch_to_try(scene: Scene) -> None:
    """No row is stored, and the names are still there: they come from the list of the lab."""
    catalogue = read(scene.system, MODEL)
    assert catalogue.searched == tuple(sorted(set(TRIED) - set(NOT_SWITCH)))
    assert catalogue.stored_on == frozenset()
    assert set(catalogue.kept_out) == set(NOT_TRIED)
    assert set(catalogue.not_switches) == set(NOT_SWITCH)


def test_a_stored_row_says_how_a_flag_stands_for_the_model(scene: Scene) -> None:
    """An own row of the model wins over the row for every model; without either a flag is off."""
    store(scene, "context.compaction", MODEL, True)
    store(scene, "tools.deferral", "*", True)
    store(scene, "tools.code_mode", "*", True)
    store(scene, "tools.code_mode", MODEL, False)
    catalogue = read(scene.system, MODEL)
    assert catalogue.stored_on == frozenset({"context.compaction", "tools.deferral"})


def test_a_stored_row_of_a_flag_the_lab_does_not_know_is_listed_not_tried(scene: Scene) -> None:
    catalogue = read(scene.system, MODEL)
    assert PROPOSE in catalogue.kept_out
    assert PROPOSE not in catalogue.searched
    assert PROPOSE not in catalogue.stored_on
