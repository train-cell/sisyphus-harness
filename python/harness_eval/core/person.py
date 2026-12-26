"""The words of the person at this computer, for the step that looks for them in a change.

Behind the wall nobody can ask how the person is called, so that step would find nothing. It gets a
home folder of its own with the same name and the two settings that name a person. Only the steps
that read a change see it, never one that starts its code.
"""

from __future__ import annotations

import os
import pwd
from pathlib import Path

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Git

SETTINGS = ("user.name", "user.email")
# Whoever has asked for it takes it away before any code of the change is started.
FOLDER = "person"


def person_in(folder: Path) -> dict[str, str]:
    """The environment that tells it."""
    about = pwd.getpwuid(os.getuid())
    real = Path(about.pw_dir)
    home = folder / FOLDER / (real.name or "home")
    home.mkdir(mode=0o700, parents=True)
    settings = Git(home, GIT_CONFIG_GLOBAL=str(home / ".gitconfig"))
    for key in SETTINGS:
        try:
            value = settings.line("config", "--file", str(real / ".gitconfig"), "--get", key)
        except CoreError:
            # intentionally ignored: the person has not set it
            continue
        settings.ask("config", "--file", str(home / ".gitconfig"), key, value)
    return {"HOME": str(home), "USER": about.pw_name, "LOGNAME": about.pw_name}
