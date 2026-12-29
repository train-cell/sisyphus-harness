"""stands in: a model with its harness, which is outside of us. It knows the right answers, as
`evals/dev/arms/scripted.py` does, and what it does with them depends on the part that it is given.

    python played_arm.py <folder of the parts> <what.json>

`what.json` says where the tasks lie, how full the window may get at least before a conversation is
shortened so that the examples of the weakness go right, which families only the old part does well,
and how much each of the two works. The examples of a tool pack go right when the real program
of the pack, called with the input of the task, gives the right answer, or when the model needs no
tool for them (`knows_abilities`). With `asks` the folder is a whole checkout, and its version is
the new one when this command, which runs its code, says `new_says`.
"""

import json
import subprocess
import sys
from pathlib import Path

from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import apply_answer

CALLS = """
const [entry, input] = process.argv.slice(1);
const { run } = await import(entry);
console.log(JSON.stringify(await run(JSON.parse(input))));
"""


def called(part: Path, prompt: str) -> str | None:
    """What the tool that the task speaks of answers for its input."""
    entry = next(part.glob("*/entry.mjs"), None)
    if entry is None:
        return None
    tools = json.loads(entry.with_name("tools.json").read_text(encoding="utf-8"))
    tool = next(one for one in tools if one["description"] in prompt)
    given = json.loads(prompt.split("```json\n", 1)[1].split("\n```", 1)[0])
    asked = json.dumps({"tool": tool["name"], "args": given})
    command = ["node", "--input-type=module", "-e", CALLS, entry.as_uri(), asked]
    done = subprocess.run(command, capture_output=True, text=True, check=True, timeout=60)
    return json.dumps(json.loads(done.stdout), ensure_ascii=False)


def main(part: Path, told: Path) -> int:
    what = json.loads(told.read_text(encoding="utf-8"))
    prompt = sys.stdin.read()
    folders = (
        folder for root in what["roots"] for folder in sorted(Path(root).glob(what["below"]))
    )
    place = next(f for f in folders if (f / "prompt.md").read_text(encoding="utf-8") == prompt)
    task = load_task(place)
    # Without the part the program has its own setting.
    settings = [json.loads(place.read_text()) for place in part.glob("*/compaction.json")]
    filled = settings[0]["trigger_ratio"] if settings else 0.8
    # A new part with a program is there, or the setting is another one.
    has_program = any(part.glob("*/entry.mjs"))
    if "asks" in what:
        words = [word.replace("{checkout}", str(part)) for word in what["asks"]]
        shown = subprocess.run(words, capture_output=True, text=True, check=True).stdout
        has_program = shown.strip() == what["new_says"]
    is_new = has_program or filled != 0.8
    is_right = task.family not in what["only_old"] or not is_new
    if task.family.startswith("case-"):
        is_right = has_program or (is_new and filled >= what["cured_from"])
    if task.family == "ability":
        said = called(part, prompt)
        is_right = said is not None and said in (task.good.final_text or "")
        is_right = is_right or what["knows_abilities"]
    answer = task.good if is_right else task.bad[0]
    if not is_right and answer.base == "good":
        apply_answer(Path.cwd(), task.good)
    apply_answer(Path.cwd(), answer)
    tokens = round(400 * (what["work"] if is_new else what["work_of_old"])) + len(prompt) % 50
    usage = {
        "input_tokens": tokens,
        "input_tokens_details": {"cached_tokens": 0},
        "output_tokens": 50,
        "output_tokens_details": {"reasoning_tokens": 0},
        "total_tokens": tokens + 50,
    }
    print(json.dumps({"usage": usage}))
    print(json.dumps({"final_text": answer.final_text or ""}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
