"""A skill that was found waits for the person in the home (plan §9.4): as a candidate in the store
of the kernel, with its proof beside its text. `learn` lists it there, and the yes of the person
puts it into a project (`packages/cli/src/work/taught.ts`). Nothing here can bring it into use.
"""

from __future__ import annotations

import hashlib
import json
import shutil
from pathlib import Path
from typing import Final

from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient

from harness_memory.curator import skill as skills
from harness_memory.vault.index import Json

PROPOSAL: Final = "proposal.json"
# The command line knows these skills by their name (`TAUGHT` in `work/taught.ts`).
TAUGHT: Final = "skill.taught-"


def hand_over(system: KernelClient, app_home: Path, folder: Path) -> Json:
    """The two words with which the person says yes. `folder` has the proposal and its skill. All
    names come from the content, so the same call makes no second candidate."""
    proof = (folder / PROPOSAL).read_bytes()
    text = (folder / json.loads(proof)["skill"] / skills.FILE).read_bytes()
    texts = {skills.FILE: text, PROPOSAL: proof}
    files = [
        {
            "path": path,
            "sha256": hashlib.sha256(texts[path]).hexdigest(),
            "bytes": len(texts[path]),
            "executable": False,
        }
        for path in sorted(texts)
    ]
    version = canonical_sha256(files)
    name = f"distill-{version[:32]}"
    place = app_home / "candidates" / name
    # What a stopped program has left there has the same name and is ours.
    shutil.rmtree(place, ignore_errors=True)
    try:
        place.mkdir(mode=0o700, parents=True)
        for path, content in texts.items():
            (place / path).write_bytes(content)
            (place / path).chmod(0o600)
        manifest: Json = {
            "artifact_id": f"{TAUGHT}{version[:16]}",
            "kind": "skill",
            "ring": "ring_2a",
            "version": "1.0.0",
            "sha256": version,
            "origin": {
                "kind": "harness",
                "reference": f"distilled from {json.loads(proof)['origin']['run_id']}",
            },
            "files": files,
        }
        wish: Json = {"command_id": name, "candidate": name, "manifest": manifest}
        staged: Json = system.call("store.stage_candidate", wish)
        return {"artifact_id": staged["artifact_id"], "sha256": staged["sha256"]}
    finally:
        shutil.rmtree(place, ignore_errors=True)
