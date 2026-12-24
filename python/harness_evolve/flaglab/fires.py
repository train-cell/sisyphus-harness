"""The fires of flags: which outputs of a batch reported that a flag's code ran.

Plan §10.2, card M4.5.

A flag fires when its code runs. An arm says in its output which flags ran, and when the lab reads
that output it writes one line to the batch: in the folder of the batch, beside the arena's journal.
The count of a flag is the number of distinct outputs that reported it, and it comes from the batch
alone. So a stop, a restart or a regrade cannot cut it, and no time window is needed. A flag that no
output of its batch reports is dead; a flag that some output reports ran, whatever its verdict says.
The lab also writes the fire into telemetry (origin `evolve_trial`), so the observer ignores it.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.observe.record import Json

ORIGIN: Final = "evolve_trial"
PROVIDER: Final = "flag-lab"
# The folder of the fires inside a batch, one file for each arm.
FIRES: Final = "fires"


def record_fire(folder: Path, arm: str, fired: list[str], digest: str) -> None:
    """Writes what one output reported. Nothing is written when no flag ran in it."""
    if not fired:
        return
    place = folder / FIRES / f"{arm}.jsonl"
    place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    line: Json = {"arm": arm, "flags_fired": sorted(set(fired)), "output_sha256": digest}
    with place.open("a", encoding="utf-8") as file:
        file.write(json.dumps(line, sort_keys=True) + "\n")


def fired_in(folder: Path) -> dict[str, int]:
    """For each flag that ran in a batch, the number of distinct outputs that reported it.

    The files are read again on every call, so the answer is the same after a stop as before it."""
    seen: dict[str, set[str]] = {}
    for place in sorted((folder / FIRES).glob("*.jsonl")):
        for raw in place.read_text(encoding="utf-8").splitlines():
            line = json.loads(raw)
            for flag in line["flags_fired"]:
                seen.setdefault(flag, set()).add(line["output_sha256"])
    return {flag: len(digests) for flag, digests in seen.items()}


def sink(
    system: KernelClient, *, model_id: str, experiment_id: str, arm: str, folder: Path
) -> Callable[[list[str], str], None]:
    """What an arm's output tells the lab: the batch's record of it, and one telemetry event."""
    session = hashlib.sha256(f"flag-lab:{experiment_id}".encode()).hexdigest()

    def note(fired: list[str], digest: str) -> None:
        record_fire(folder, arm, fired, digest)
        if not fired:
            return
        wish: Json = {
            "origin_id": ORIGIN,
            "session_hash": session,
            "model_id": model_id,
            "provider_id": PROVIDER,
            "kind": "task_done",
            "artifact_versions": {},
            "metadata": {
                "flags_fired": sorted(set(fired)),
                "output_sha256": digest,
                "experiment_id": experiment_id,
                "arm": arm,
            },
        }
        system.call("ledger.record_telemetry", wish)

    return note
