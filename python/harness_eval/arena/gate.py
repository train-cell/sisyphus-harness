"""The gate for the programs of other agents (plan §8.6, §19.5).

A foreign arm starts another agent's program. It runs only when its name is given with
`--allow-live` and its entry states a permitted route: the terms, the day they were read and what
they allow. Nothing else turns it on. The gate reads the command and follows the program's link; a
renamed copy, or a script that starts such a program itself, is not recognized.
"""

from __future__ import annotations

import os
import shutil
from collections.abc import Iterable

from harness_eval.arena.adapters import Arm
from harness_eval.arena.adapters.base import NOT_PERMITTED, PROMPT_SLOT, foreign_word
from harness_eval.arena.errors import ArenaError


def names_another_agent(arm: Arm, path: str) -> str | None:
    """The word in the arm's command, or in the file its program really is, that names one."""
    argv = arm.adapter.command(PROMPT_SLOT)
    word = foreign_word(argv)
    program = shutil.which(argv[0], path=path)
    if word is None and program is not None:
        word = foreign_word([os.path.realpath(program)])
    return word


def check_gate(arms: Iterable[Arm], allow_live: frozenset[str], path: str) -> None:
    """Refuse the whole run when one arm may not start. `path` is where programs are looked up."""
    for arm in arms:
        word = names_another_agent(arm, path)
        if word is None and not arm.foreign:
            continue
        if arm.name not in allow_live:
            raise ArenaError(
                "ERR_LIVE_NOT_ALLOWED",
                f"arm {arm.name} names another agent's program ({word}); it runs only with "
                f"--allow-live {arm.name}",
            )
        if arm.permitted_route is None:
            raise ArenaError(
                "ERR_ROUTE_NOT_PERMITTED",
                f"arm {arm.name} has no permitted route ({NOT_PERMITTED}); see the arena guide",
            )
