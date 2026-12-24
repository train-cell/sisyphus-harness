"""All that was written down before the first run, as one number."""

from __future__ import annotations

import hashlib

from harness_protocol.canonical import canonical_sha256

from harness_experiments.pilot import follow, skills
from harness_experiments.pilot.stories import Stories


def settings_sha256(stories: Stories) -> str:
    """The requests, the cases and the stories, with the ends that they have to have."""
    files = [hashlib.sha256(one.read_bytes()).hexdigest() for one in (skills.FILE, *follow.FILES)]
    return canonical_sha256([stories.sha256, *files])
