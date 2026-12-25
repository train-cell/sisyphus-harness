"""The arm of the pilot (plan §11.6 E6), as the Arena starts it: the program itself with one version
of a part, and a played model behind an address.

    python -I arm.py <folder of the parts> <told.json> [<checkout>]

`told.json` says which played model it is, with patterns where the tasks lie, and in which folder
the kernel gets a short name for its home. In `others` it can have another model for a family of
tasks. With a checkout the program and its kernel are those of that version. The model knows the
right answer of each task, as `evals/dev/arms/scripted.py` does, so its numbers say nothing about
any real one. Many tasks can ask the same words, each about files of its own: so it looks at both.
What it does with the answer depends on what the harness has sent: `arm.ts` looks for the words of
the change in the request itself, and never in the folder of the parts.
"""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from harness_eval.graders.model import Answer, TaskSpec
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


def files_in(folder: Path) -> dict[str, bytes]:
    """The files of a project before anybody works in it, without the history from the Arena."""
    found = {}
    for top, folders, names in os.walk(folder):
        folders[:] = [name for name in folders if name != ".git"]
        for path in (Path(top, name) for name in names):
            told = str(path.readlink()).encode() if path.is_symlink() else path.read_bytes()
            found[path.relative_to(folder).as_posix()] = told
    return found


def task_of(patterns: list[str], prompt: str, work: Path) -> TaskSpec:
    """The task with this prompt and this project. It may lie in more than one place."""
    # The patterns begin at the root of the disk.
    below = [str(Path(one).relative_to("/")) for one in patterns]
    folders = (one for pattern in below for one in sorted(Path("/").glob(pattern)))
    here = files_in(work)
    found = [
        load_task(one)
        for one in folders
        if (one / "prompt.md").read_text(encoding="utf-8") == prompt
        and files_in(one / "repo") == here
    ]
    if not found:
        raise LookupError("no task has this prompt and this project")
    if any((one.good, one.bad) != (found[0].good, found[0].bad) for one in found):
        raise LookupError(f"{len(found)} tasks ask this of the same project, with other answers")
    return found[0]


def main(parts: Path, told: Path, checkout: Path | None = None) -> int:
    given = json.loads(told.read_text(encoding="utf-8"))
    prompt, work = sys.stdin.read(), Path.cwd()
    try:
        task = task_of(given["tasks"], prompt, work)
    except LookupError as error:
        print(error, file=sys.stderr)
        return 2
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
        "model": given.get("others", {}).get(task.family, given["model"]),
        "parts": str(parts),
        "names": given["names"],
        "checkout": None if checkout is None else str(checkout),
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
    sys.exit(main(*map(Path, sys.argv[1:4])))
