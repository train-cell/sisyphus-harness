"""For the tests of `evolve switches`, which are not written in Python: five small questions, each
of a kind of its own, as the lab needs them. The right answer to all of them is `RIGHT`.

    python -m tests.harness_evolve.flaglab.open_suite <folder> <most tokens of one task>
"""

from __future__ import annotations

import sys
from pathlib import Path

from harness_eval.graders.authoring import write_task
from tests.harness_eval.arena.arena_kit import last_line, question_draft

RIGHT = last_line(5)


def main(folder: Path, token_limit: int) -> None:
    for number in range(5):
        name = f"open-{number}"
        draft = question_draft(name) | {"family": name, "token_limit": token_limit}
        draft["prompt"] = f"{draft['prompt']}\nThis is question {number}.\n"
        write_task(folder / "tasks" / name, draft)
    print(RIGHT)


if __name__ == "__main__":
    main(Path(sys.argv[1]), int(sys.argv[2]))
