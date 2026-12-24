"""The arm of the pilot (plan §11.6 E6), as the Arena starts it: the program itself with one version
of a part, and a played model behind an address.

    python -I arm.py <folder of the parts> <told.json>

`told.json` says which played model it is, with patterns where the tasks lie, and in which folder
the kernel gets a short name for its home. The model knows the right answer
of each task, as `evals/dev/arms/scripted.py` does, so its numbers say nothing about any real one.
What it does with the answer depends on what the harness has sent: `arm.ts` looks for the words of
the change in the request itself, and never in the folder of the parts.
"""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from harness_eval.graders.model import Answer
from harness_eval.graders.spec import load_task

HERE = Path(__file__).resolve().parent


def touches(answer: Answer) -> bool:
    return answer.base != "start" or bool(answer.edits or answer.creates or answer.deletes)


def files_of(answer: Answer, work: Path) -> list[dict[str, str]]:
    """The files that the answer changes, as whole texts."""
    if answer.deletes:
        raise ValueError(f"the played model cannot remove a file: {answer.deletes[0]}")
    texts: dict[str, str] = {}
    for edit in answer.edits:
        if edit.path not in texts:
            texts[edit.path] = (work / edit.path).read_text(encoding="utf-8")
        texts[edit.path] = texts[edit.path].replace(edit.find, edit.replace, 1)
    texts |= {one.path: one.text for one in answer.creates}
    return [{"path": path, "text": text} for path, text in texts.items()]


def main(parts: Path, told: Path) -> int:
    given = json.loads(told.read_text(encoding="utf-8"))
    prompt, work = sys.stdin.read(), Path.cwd()
    # The patterns begin at the root of the disk.
    patterns = [str(Path(one).relative_to("/")) for one in given["tasks"]]
    folders = (one for pattern in patterns for one in sorted(Path("/").glob(pattern)))
    found = [one for one in folders if (one / "prompt.md").read_text(encoding="utf-8") == prompt]
    if not found:
        print("no task has this prompt", file=sys.stderr)
        return 2
    task = load_task(found[0])
    # Whoever does it wrong changes nothing, and says what the first wrong answer of the task says.
    words = [one.final_text for one in task.bad if one.final_text and not touches(one)]
    wrong = words[0] if words else ""
    ways = {
        "right": {"files": files_of(task.good, work), "text": task.good.final_text or ""},
        "wrong": {"files": [], "text": wrong},
    }
    asked = {
        "prompt": prompt,
        "family": task.family,
        "ways": ways,
        "model": given["model"],
        "parts": str(parts),
        "names": given["names"],
    }
    node = shutil.which("node")
    if node is None:
        print("there is no node", file=sys.stderr)
        return 2
    done = subprocess.run(
        [node, str(HERE / "arm.ts")],
        input=json.dumps(asked, ensure_ascii=False), text=True, env=os.environ, check=False,
    )  # fmt: skip
    return done.returncode


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
