"""The model that solves the tasks of the trials of G1 (plan §11.5), as the Arena starts it.

    python -I solver.py <folder of the parts> <told.json>

stands in: a model with its harness, which is outside of us. It is the one of the growth trial in
the tests (`python/tests/harness_evolve/prove/played_arm.py`): what the missing tool is for it can
do only with the pack, by calling the real program of the pack with the input of the task, and all
the rest it does right with and without it. `told.json` says where the tasks lie, and which families
of tasks it does wrong as soon as a pack is there (`harms`).

In the suites of the repository many tasks ask the same words about other files. So it finds its
task as the arm of the pilot does (`evals/experiments/e6/arm.py`), by the words and by the project.
"""

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType

from harness_eval.graders.workspace import apply_answer

ROOT = Path(__file__).resolve().parents[3]


def _file(path: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(Path(path).stem, ROOT / path)
    if spec is None or spec.loader is None:
        raise ImportError(path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main(parts: Path, told: Path) -> int:
    given = json.loads(told.read_text(encoding="utf-8"))
    prompt, work = sys.stdin.read(), Path.cwd()
    try:
        task = _file("evals/experiments/e6/arm.py").task_of(given["tasks"], prompt, work)
    except LookupError as error:
        print(error, file=sys.stderr)
        return 2
    has_pack = any(parts.glob("*/entry.mjs"))
    is_right = not (has_pack and task.family in given["harms"])
    if task.family == "ability":
        said = _file("python/tests/harness_evolve/prove/played_arm.py").called(parts, prompt)
        is_right = said is not None and said in (task.good.final_text or "")
    answer = task.good if is_right else task.bad[0]
    if not is_right and answer.base == "good":
        apply_answer(work, task.good)
    apply_answer(work, answer)
    tokens = 400 + len(prompt) % 50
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
