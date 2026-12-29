"""What the overlay is called in the repository of the person."""

from __future__ import annotations

import os
from typing import Final

BRANCH: Final = "overlay"
TIP: Final = f"refs/heads/{BRANCH}"
# Every other name in git that is ours stands below this one.
OURS: Final = "refs/harness/"
# The commit of the release on which the overlay stands. It moves together with the branch.
BASE: Final = f"{OURS}overlay/base"
# What stood there before an update: the tip and the base, below the time.
KEPT: Final = f"{OURS}kept/"
KEPT_TIP, KEPT_BASE = "tip", "base"
MOST_KEPT: Final = 3
# What stood there before a way back, so that nothing is lost with it.
LEFT: Final = f"{OURS}left/"
# While somebody looks at an update it hangs on this name, so git cleans nothing of it away.
COMING: Final = f"{OURS}update/"

# These lines at the end of a commit say what it is. The commits are the record.
CHANGE: Final = "Harness-Change"
VERSION: Final = "Harness-Version"
TAKES_BACK: Final = "Harness-Takes-Back"
RELEASE: Final = "Harness-Release"
# The commit of the release that stood under the overlay before this one.
FROM: Final = "Harness-From"

# No program of the repository is started: no hook, no driver, no filter, and not the one that would
# name what a borrowed store of objects has.
QUIET: Final = {
    "GIT_CONFIG_COUNT": "3",
    "GIT_CONFIG_KEY_0": "core.hooksPath",
    "GIT_CONFIG_VALUE_0": os.devnull,
    "GIT_CONFIG_KEY_1": "gc.auto",
    "GIT_CONFIG_VALUE_1": "0",
    "GIT_CONFIG_KEY_2": "core.alternateRefsCommand",
    "GIT_CONFIG_VALUE_2": "/usr/bin/true",
}
# The commits of the overlay stay here, and they say who has made them: this program. Whoever sends
# one to the public project gives it a name of their own choice.
_WHO: Final = ("local overlay", "overlay@localhost")
IDENTITY: Final = {
    "GIT_AUTHOR_NAME": _WHO[0],
    "GIT_AUTHOR_EMAIL": _WHO[1],
    "GIT_COMMITTER_NAME": _WHO[0],
    "GIT_COMMITTER_EMAIL": _WHO[1],
}
