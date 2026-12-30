"""Where the words of the person in a job on offer may go (plan §11.4, H11).

A job is made of what the person has typed (`job.py`), and beside it stands the rule of the runs in
which they have typed it: what one of them could not send away, the job cannot either. A critic
gets a change whole, so the rule counts for the critic too. A model on this computer may always
read them. The command line asks the same once more before anything is sent
(`packages/cli/src/work/kept-words.ts`)."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.kinds import ARTIFACT_OF, AUTOMATION
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import version_files

FILE: Final = "blueprint.json"


def reader_of(system: KernelClient, app_home: Path, candidate: Json) -> Callable[[str], bool]:
    """Whether a provider away from this computer may read this change. A critic sees the old
    version beside the new one, so both of them have to allow it."""
    if candidate.get("artifact_type") != ARTIFACT_OF[AUTOMATION]:
        return lambda provider: True
    digests = [candidate["candidate_sha256"], candidate.get("baseline_sha256")]
    rules = [_rule_of(system, app_home, candidate["artifact_id"], one) for one in digests if one]
    return lambda provider: all(provider in rule for rule in rules)


def _rule_of(system: KernelClient, app_home: Path, artifact_id: str, sha256: str) -> frozenset[str]:
    """The providers that may have its words. What does not read allows nobody."""
    manifest = system.call("store.get_manifest", {"artifact_id": artifact_id, "sha256": sha256})
    try:
        rule = json.loads(version_files(app_home, manifest)[FILE])["privacy"]
        return (
            frozenset() if rule["local_only"] is not False else frozenset(rule["allowed_providers"])
        )
    except (EvolveFailure, ValueError, KeyError, TypeError):
        # intentionally ignored: nobody can say then where these words may go
        return frozenset()
