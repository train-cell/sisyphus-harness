"""A skill that was found waits in the store of the home, with its proof, and nobody uses it
(`harness_memory.distill.hand_over`). The kernel and the store are the real ones."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from harness_memory.distill.__main__ import main
from harness_memory.vault.index import Json
from tests.harness_memory.distill_support import LEARNS, SKILL, program
from tests.harness_memory.memory_support import Lab


def growth(lab: Lab, is_open: bool) -> None:
    wish: Json = {"command_id": f"growth-{is_open}", "growth_enabled": is_open}
    wish["evolution_enabled"] = True
    lab.owner.call("guards.set_killswitch", wish)


def found(lab: Lab) -> list[Json]:
    items = lab.system.call("store.list_artifacts", {})["items"]
    return [one for one in items if one["artifact_id"].startswith("skill.taught-")]


def test_a_found_skill_waits_in_the_store_with_its_proof(
    lab: Lab, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    growth(lab, True)
    command = [*program(tmp_path / "all", LEARNS)[3:], "--app-home", str(lab.home)]
    assert main(command) == 0
    said = json.loads(capsys.readouterr().out)
    waits = said["waits"]
    # It is there and in no use.
    assert found(lab) == [{"artifact_id": waits["artifact_id"], "current_sha256": None}]
    manifest = lab.system.call("store.get_manifest", waits)
    assert manifest["origin"] == {"kind": "harness", "reference": "distilled from run-1"}
    folder = lab.home / "store" / "artifacts" / waits["artifact_id"] / "versions" / waits["sha256"]
    assert (folder / "SKILL.md").read_text() == SKILL
    proof = (folder / "proposal.json").read_bytes()
    assert proof == (tmp_path / "all" / "work" / "proposal.json").read_bytes()
    assert json.loads(proof)["origin"]["from_outside"] == ["network"]
    # Nothing of ours is left beside the store, and the same command finds the same one.
    assert list((lab.home / "candidates").iterdir()) == []
    assert main(command) == 0
    assert json.loads(capsys.readouterr().out)["waits"] == waits
    assert len(found(lab)) == 1


def test_what_the_store_does_not_take_is_said_and_the_result_stays(
    lab: Lab, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    growth(lab, False)
    command = [*program(tmp_path / "all", LEARNS)[3:], "--app-home", str(lab.home)]
    assert main(command) == 0
    heard = capsys.readouterr()
    said = json.loads(heard.out)
    assert (said["reached"], said["waits"], found(lab)) == (True, None, [])
    assert "it does not wait for a yes" in heard.err
    # When the person has opened it, the same command hands it over. Nobody is paid a second time.
    growth(lab, True)
    assert main(command) == 0
    assert json.loads(capsys.readouterr().out)["waits"] is not None
    assert (tmp_path / "all" / "asked").read_text() == "x"


def test_without_a_home_nothing_waits(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(program(tmp_path / "all", LEARNS)[3:]) == 0
    assert json.loads(capsys.readouterr().out)["waits"] is None
