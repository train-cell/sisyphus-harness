"""Which skills the scheduled jobs need. A job may run once a month, so its last run says too
little: the jobs themselves are read.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Final

from harness_protocol.client import KernelError

from harness_memory.curator.shelf import pages
from harness_memory.curator.skill import Skill, same_name
from harness_memory.errors import MemoryFailure
from harness_memory.vault.index import Caller

# Where the scheduler keeps what a job does (packages/cron).
JOBS_PROJECT: Final = "cron"


@dataclass(slots=True)
class Jobs:
    # The names and IDs that jobs name, and everything that they say, in one form.
    named: set[str] = field(default_factory=set)
    texts: list[str] = field(default_factory=list)
    # The same goals as they were written.
    goals: list[str] = field(default_factory=list)
    # How many jobs are switched on.
    number: int = 0
    # Why nobody can tell what the jobs need, or "".
    problem: str = ""

    def use(self, skill: Skill) -> bool:
        name, skill_id = same_name(skill.name), same_name(skill.id)
        if skill.id in self.named or name in self.named:
            return True
        return any(name in text or skill_id in text for text in self.texts)


def of_jobs(system: Caller, *, has_paused: bool = False) -> Jobs:
    """What every job that is switched on needs. When one of them cannot be read, that is said: then
    no skill may be put away. `has_paused`: also the ones that their person has paused."""
    found = Jobs()
    try:
        for job in pages(system, "cron.list"):
            if job["enabled"] or has_paused:
                found.number += 1
                _read(system, job["blueprint_sha256"], found)
    except (KernelError, MemoryFailure, ValueError) as problem:
        found.problem = f"a job cannot be read ({problem})"
    return found


def _read(system: Caller, sha256: str, found: Jobs) -> None:
    data = bytearray()
    while True:
        part = system.call(
            "store.get_blob",
            {"sha256": sha256, "project_id": JOBS_PROJECT, "offset": len(data)},
        )
        data += bytes.fromhex(part["data_hex"])
        if part["length"] == 0 or len(data) >= part["total"]:
            break
    does = json.loads(data)
    if not isinstance(does, dict):
        raise MemoryFailure("ERR_SKILL_JOBS", "it is described in another form")
    skills = does.get("skills", [])
    if isinstance(skills, list):
        for name in skills:
            found.named |= {name, same_name(name)} if isinstance(name, str) else set()
    if isinstance(does.get("goal"), str):
        found.goals.append(does["goal"])
        found.texts.append(same_name(does["goal"]))
