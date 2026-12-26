"""stands in: a model with its harness, which is outside of us. It knows the right answers, and what
it needs for them depends on the switches of the part that it is given.

    python played_switches.py <folder of the parts> <what.json>

`what.json`: `suite` is where the tasks lie; `tokens` and `loses` say what happens when all of some
switches are on; `never_fires` are switches that change nothing; `says` is how the program tells
what it used: `well`, `nothing`, `other_model` or `no_tokens`; `slow_s` is how long it takes.
"""

import json
import math
import sys
import time
from pathlib import Path

from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import apply_answer


def main(parts: Path, told: Path) -> int:
    what = json.loads(told.read_text(encoding="utf-8"))
    prompt = sys.stdin.read()
    place = next(
        folder
        for folder in sorted(Path(what["suite"]).glob("tasks/*"))
        if (folder / "prompt.md").read_text(encoding="utf-8") == prompt
    )
    task = load_task(place)
    [part] = parts.glob("flags.for-*/flags.json")
    said = json.loads(part.read_text(encoding="utf-8"))
    on = {one["flag_id"] for one in said["switches"] if one["is_on"]}
    is_right = not any(set(some) <= on and task.id in lost for some, lost in what["loses"])
    apply_answer(Path.cwd(), task.good if is_right else task.bad[0])
    time.sleep(what["slow_s"])

    factor = math.prod(value for some, value in what["tokens"] if set(some) <= on)
    tokens = round(4_000 * factor) + len(prompt) % 50
    usage = {
        "input_tokens": tokens,
        "input_tokens_details": {"cached_tokens": 0},
        "output_tokens": 50,
        "output_tokens_details": {"reasoning_tokens": 0},
        "total_tokens": tokens + 50,
    }
    fired = sorted(on - set(what["never_fires"]))
    used = {
        "model_id": "other" if what["says"] == "other_model" else said["model_id"],
        "flags": [{"flag_id": flag, "times": 1} for flag in fired],
    }
    if what["says"] == "no_tokens":
        usage |= {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
    if what["says"] != "nothing":
        print(json.dumps({"account": {"format": "account/1", "used": used}}), file=sys.stderr)
    print(json.dumps({"usage": usage}))
    answer = task.good if is_right else task.bad[0]
    print(json.dumps({"final_text": answer.final_text or ""}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
