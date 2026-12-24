"""Hands a draft to the store of the kernel as a version. Nothing here can put one into use."""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Final

from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import Draft
from harness_evolve.propose.part import files_of, next_version

# From the ring for text upwards. The store knows which one the files need, so it is asked.
RINGS: Final = ("ring_2a", "ring_2b", "ring_1")


def stage(system: KernelClient, app_home: Path, draft: Draft, case_id: str) -> str:
    """The digest of the version. The folder has the name of the content, and the command the one of
    the whole manifest: the same call after a crash makes no second version, and the same change can
    come again for another case."""
    part = draft.part
    name = f"evolve-{draft.sha256[:32]}"
    folder = app_home / "candidates" / name
    # What a stopped program has left there has the same name and is ours.
    shutil.rmtree(folder, ignore_errors=True)
    try:
        for path, content in draft.files.items():
            target = folder / path
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            target.write_bytes(content)
            target.chmod(0o700 if path in part.executable else 0o600)
        manifest: Json = {
            "artifact_id": part.artifact_id,
            "kind": part.kind,
            "version": next_version(part.version) if part.is_in_use else part.version,
            "sha256": draft.sha256,
            "origin": {"kind": "harness", "reference": case_id},
            "files": files_of(draft.files, part.executable),
        }
        if part.sha256 is not None:
            manifest |= {"previous_version": part.version, "previous_sha256": part.sha256}
        for ring in RINGS:
            whole = manifest | {"ring": ring}
            mark = canonical_sha256(whole)[:32]
            wish: Json = {"command_id": f"stage-{mark}", "candidate": name, "manifest": whole}
            try:
                return str(system.call("store.stage_candidate", wish)["sha256"])
            except KernelError as problem:
                if problem.code != "ERR_RING_TOO_LOW" or ring == RINGS[-1]:
                    raise
        raise AssertionError("one of the rings answers")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
