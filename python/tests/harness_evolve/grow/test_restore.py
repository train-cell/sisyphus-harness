"""Look first for the plugins that were grown (plan H3, §12, R7 and R9). A plugin that the store has
live is found and used; a plugin that was archived with `store.archive_organ` is proposed for
restore with the exact command, and when the owner says yes it goes back through the kernel's own
`store.restore_organ`. The kernel, the store and the notes are the real ones.

A plugin is made live with the store's own promotion tool (`store-probe promote`) while the kernel
is stopped: the gate cannot reach a toolpack yet (see test_gate.py), so this is the only way a live
plugin exists in a test. The model is the played one."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth, restore_organ
from harness_evolve.observe.cases import Case
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

__all__ = ["desk"]


def made_and_promoted(made: Desk, tmp_path: Path) -> tuple[Grown, Case]:
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    case = gap_named(made, CAPABILITY)
    outcome = grow(made, a_writer(folder_at(tmp_path, "grown")), case)
    assert isinstance(outcome, Grown), outcome
    probe = kernel_binary().with_name("store-probe")
    with made.work.lab.stopped():
        subprocess.run(
            [str(probe), str(made.home / "store"), "promote", outcome.artifact_id, outcome.sha256],
            check=True,
            timeout=PATIENCE_S,
        )
    live = made.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert {one["artifact_id"]: one["current_sha256"] for one in live}[outcome.artifact_id] == (
        outcome.sha256
    )
    return outcome, case


def test_a_live_plugin_that_answers_the_gap_is_found_and_used(desk: Desk, tmp_path: Path) -> None:
    outcome, case = made_and_promoted(desk, tmp_path)
    folder = folder_at(tmp_path, "again")
    again = grow(desk, a_writer(folder), case)
    assert isinstance(again, NoGrowth) and again.code == "found", again
    assert again.looked is not None and again.looked.hit is not None
    assert (again.looked.hit.kind, again.looked.hit.action) == ("plugin", "use")
    assert again.looked.hit.ref == outcome.artifact_id
    assert not (folder / "asked.json").exists(), "a found plugin asks nobody"


def test_an_archived_plugin_is_proposed_for_restore_with_the_exact_command(
    desk: Desk, tmp_path: Path
) -> None:
    outcome, case = made_and_promoted(desk, tmp_path)
    desk.system.call("store.archive_organ", {"artifact_id": outcome.artifact_id})
    assert outcome.artifact_id in desk.system.call("store.list_organs", {"limit": 50})["items"]
    folder = folder_at(tmp_path, "archived")
    again = grow(desk, a_writer(folder), case)
    assert isinstance(again, NoGrowth) and again.code == "restore", again
    command = f"grow --restore {outcome.artifact_id}"
    assert command in again.why, again.why
    assert again.looked is not None and again.looked.hit is not None
    assert (again.looked.hit.kind, again.looked.hit.action) == ("plugin", "restore")
    assert not (folder / "asked.json").exists(), "a restore proposal asks nobody"


def test_the_owners_yes_puts_the_plugin_back_through_the_kernels_store(
    desk: Desk, tmp_path: Path
) -> None:
    outcome, case = made_and_promoted(desk, tmp_path)
    desk.system.call("store.archive_organ", {"artifact_id": outcome.artifact_id})
    restored = restore_organ(desk.owner, outcome.artifact_id)
    assert restored == {"artifact_id": outcome.artifact_id, "restored": True}, restored
    live = desk.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert {one["artifact_id"]: one["current_sha256"] for one in live}[outcome.artifact_id] == (
        outcome.sha256
    )
    assert outcome.artifact_id not in desk.system.call("store.list_organs", {"limit": 50})["items"]
    again = grow(desk, a_writer(folder_at(tmp_path, "back")), case)
    assert isinstance(again, NoGrowth) and again.code == "found", again


def test_the_restore_command_that_the_proposal_names_puts_the_plugin_back(
    desk: Desk, tmp_path: Path
) -> None:
    """The person types the command the proposal names; it is their own yes, through the owner's
    connection, and the kernel's store does the restore. The same command as a person types it."""
    outcome, _ = made_and_promoted(desk, tmp_path)
    desk.system.call("store.archive_organ", {"artifact_id": outcome.artifact_id})
    environment = {**os.environ, "PYTHONPATH": str(REPO_ROOT / "python")}
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "harness_evolve.grow",
            "restore",
            "--app-home",
            str(desk.home),
            outcome.artifact_id,
        ],
        capture_output=True,
        text=True,
        env=environment,
        timeout=PATIENCE_S,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["outcome"] == "restored" and said["live"] is True, said
    assert "restored" in said["text"] and "επαναφέρθηκε" in said["text"], said
    live = desk.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert {one["artifact_id"]: one["current_sha256"] for one in live}[outcome.artifact_id] == (
        outcome.sha256
    )
