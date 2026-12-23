"""A scripted arm: it gives the known right or wrong answer of a task and prints made-up usage.

It exists to test the measuring tools (plan §11.4). It reads `answers.toml`, which no candidate may
do, so its numbers say nothing about any model. What it does depends only on its profile, the task
and the family of the task. So a run can be repeated, and two arms fail at the same hard tasks.

Usage: `python -I scripted.py <profile> <folder of a suite>`, with the prompt on standard input.
The profiles are in `profiles.json` beside this file:

- `unsolved`: the share of families whose tasks this arm never solves. An arm with a larger share
  also fails wherever one with a smaller share fails;
- `unsteady`: the share of families, after those, where chance decides for each arm and task;
- `work`: its tokens as a multiple of the usual ones.
"""

import hashlib
import json
import sys
from pathlib import Path

from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import apply_answer

HERE = Path(__file__).resolve().parent


def draw(*words: str) -> float:
    """A number from 0 up to 1 that is always the same for the same words."""
    digest = hashlib.sha256("\0".join(words).encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


def is_solved(arm: str, profile: dict[str, float], task: str, family: str) -> bool:
    level = draw("level", family)
    if level < profile["unsolved"]:
        return False
    if level < profile["unsolved"] + profile["unsteady"]:
        return draw("chance", arm, task) < 0.5
    return True


def usage(arm: str, work: float, task: str) -> list[dict[str, object]]:
    """The calls of one attempt as the Responses API reports them: cached tokens are part of the
    input, reasoning tokens are part of the output."""
    calls: list[dict[str, object]] = []
    seen = 0
    for number in range(2 + int(5 * draw("calls", task))):
        place = (task, str(number))
        size = work * (0.95 + 0.1 * draw("noise", arm, *place))
        fresh = round(size * (600 + 2400 * draw("fresh", *place)))
        written = round(size * (150 + 850 * draw("output", *place)))
        calls.append(
            {
                "input_tokens": seen + fresh,
                "input_tokens_details": {"cached_tokens": seen},
                "output_tokens": written,
                "output_tokens_details": {"reasoning_tokens": written // 3},
                "total_tokens": seen + fresh + written,
            }
        )
        seen += fresh
    return calls


def main(arm: str, suite: Path) -> int:
    profile = json.loads((HERE / "profiles.json").read_text(encoding="utf-8"))[arm]
    prompt = sys.stdin.read()
    folders = sorted((suite / "tasks").iterdir())
    found = [f for f in folders if (f / "prompt.md").read_text(encoding="utf-8") == prompt]
    if len(found) != 1:
        print(f"{len(found)} tasks of this suite have this prompt", file=sys.stderr)
        return 2
    task = load_task(found[0])
    answer = task.good
    if not is_solved(arm, profile, task.id, task.family):
        answer = task.bad[int(len(task.bad) * draw("wrong", task.id))]
        if answer.base == "good":
            apply_answer(Path.cwd(), task.good)
    apply_answer(Path.cwd(), answer)
    for call in usage(arm, profile["work"], task.id):
        print(json.dumps({"usage": call}))
    print(json.dumps({"final_text": answer.final_text or ""}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], Path(sys.argv[2])))
