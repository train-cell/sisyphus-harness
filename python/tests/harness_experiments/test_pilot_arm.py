"""The arm of the pilot knows which task it stands in, and works differently only when the harness
has sent the words of a change (plan §11.6 E6). It is the real one, with the program, a kernel and
a sandbox of its own.

stands in: the played model behind its address, for a real one, which would cost money.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.graders.authoring import write_task
from harness_evolve.observe import Case
from harness_evolve.observe.examples import drafts_for
from harness_evolve.propose import operators
from harness_evolve.propose.part import built_in
from harness_experiments.kernel import alone, short_base
from harness_experiments.pilot.stories import load_stories
from tests.harness_protocol.client_support import REPO_ROOT

ARM = REPO_ROOT / "evals" / "experiments" / "e6" / "arm.py"
CASE = Case(
    case_id="case-" + "0a" * 16,
    kind="failure",
    cause="wrong_project",
    at="read",
    model_id="small",
    project_type="python",
    language="el",
    next_step="check_input",
    occasions=(),
    independent=2,
    of_tasks=2,
    slowed=0,
)
# It does every task right, whatever it is told.
MODEL = {
    "id": "able",
    "heeds": [],
    "weak": [],
    "is_cured": True,
    "spoiled": [],
    "is_brief": False,
}


# stands in: the Arena, which starts the arm in the same way. The arm itself is the real program.
class Place:
    """Where the arm works: some tasks, and a short folder for the addresses of its kernels."""

    def __init__(self, folder: Path, names: Path) -> None:
        self._folder = folder
        self._attempts = 0
        self.tasks, self.copies = folder / "tasks", folder / "copies"
        self._names = names
        self._told = folder / "told.json"
        self.plays(MODEL)
        (folder / "parts").mkdir()

    def plays(self, model: dict[str, object]) -> None:
        tasks = [str(root / "*") for root in (self.tasks, self.copies)]
        about = {"tasks": tasks, "model": model, "names": str(self._names)}
        self._told.write_text(json.dumps(about), encoding="utf-8")

    def write(self) -> list[Path]:
        """Two examples that ask the same words, each about a shop of its own."""
        folders = []
        for draft in drafts_for(CASE, 2):
            folders.append(self.tasks / draft["id"])
            write_task(folders[-1], draft)
        assert len({asked(folder) for folder in folders}) == 1
        return folders

    def attempt(
        self, folder: Path, prompt: str | None = None, parts: str = "parts"
    ) -> subprocess.CompletedProcess[str]:
        """What the arm says in the project of this task, as the Arena would start it. `parts` is
        the folder with one version of the part."""
        self._attempts += 1
        work, home = (self._folder / f"{name}-{self._attempts}" for name in ("work", "home"))
        shutil.copytree(folder / "repo", work)
        author = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"]
        for words in (["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "start"]):
            subprocess.run(["git", *author, *words], cwd=work, check=True)
        home.mkdir(mode=0o700)
        return subprocess.run(
            [sys.executable, "-I", str(ARM), str(self._folder / parts), str(self._told)],
            input=asked(folder) if prompt is None else prompt,
            cwd=work, env=os.environ | {"APP_HOME": str(home)}, capture_output=True, text=True,
            check=False,
        )  # fmt: skip


def asked(folder: Path) -> str:
    return (folder / "prompt.md").read_text(encoding="utf-8")


def last_line(done: subprocess.CompletedProcess[str]) -> dict[str, object]:
    """The line of JSON that the task wants at the end of the answer."""
    assert done.returncode == 0, done.stderr
    final = json.loads(done.stdout.splitlines()[-1])["final_text"]
    found: dict[str, object] = json.loads(final.strip().splitlines()[-1])
    return found


def wanted(folder: Path) -> dict[str, object]:
    answer = json.loads((folder / "grader" / "answer.json").read_text(encoding="utf-8"))
    return {name: values[0] for name, values in answer.items()}


@pytest.fixture
def place(tmp_path: Path) -> Iterator[Place]:
    base = short_base(f"arm-{os.getpid()}")
    with alone(tmp_path / "out", base):
        yield Place(tmp_path, base)


def test_two_tasks_that_ask_the_same_get_their_own_answers(place: Place) -> None:
    first, second = place.write()
    assert wanted(first) != wanted(second)
    for folder in (first, second):
        assert last_line(place.attempt(folder)) == wanted(folder)


@pytest.mark.parametrize(("is_cured", "heeded"), [(True, True), (False, False)])
def test_a_change_works_by_its_words_and_not_by_the_name_of_its_folder(
    place: Place, tmp_path: Path, is_cured: bool, heeded: bool
) -> None:
    """The model of the story, and the change that the engine itself would propose. It lies in the
    folder with the name of the old version, so whoever went by the name would get it wrong."""
    stories = load_stories()
    told = {**stories.named("kept" if is_cured else "no-gain").model, "heeds": [*stories.heeds]}
    place.plays(told)
    first, _ = place.write()
    case = replace(CASE, model_id=str(told["id"]))
    [(artifact_id, kind)] = operators.parts_for(case)
    drafts = operators.drafts_for(case, built_in(artifact_id, kind))
    # The first rule is the one that the stories propose. The second one says something else.
    for name, draft in zip(("baseline", "other"), drafts, strict=True):
        for path, data in draft.files.items():
            (tmp_path / name / artifact_id).mkdir(parents=True)
            (tmp_path / name / artifact_id / path).write_bytes(data)
    (tmp_path / "candidate").mkdir()
    is_right = {
        name: last_line(place.attempt(first, parts=name)) == wanted(first)
        for name in ("baseline", "candidate", "other")
    }
    assert is_right == {"baseline": heeded, "candidate": False, "other": False}


def test_the_same_task_may_lie_in_two_places_but_only_with_one_answer(place: Place) -> None:
    first, _ = place.write()
    # As an example of a case that is also one of its trial.
    twin = place.copies / first.name
    shutil.copytree(first, twin)
    assert last_line(place.attempt(first)) == wanted(first)
    answers = twin / "answers.toml"
    days = f'"days": {wanted(first)["days"]}'
    text = answers.read_text(encoding="utf-8")
    assert days in text
    answers.write_text(text.replace(days, '"days": 99', 1), encoding="utf-8")
    done = place.attempt(first)
    assert (done.returncode, done.stdout) == (2, "")
    assert "2 tasks ask this of the same project" in done.stderr


@pytest.mark.parametrize(("ending", "knows"), [(".go", True), (".zig", False)])
def test_what_the_code_index_says_decides_about_a_question_of_code(
    place: Place, ending: str, knows: bool
) -> None:
    """The model asks the index of the program first. When that one names nobody, as in a language
    that it does not read, the model does not know the answer."""
    asked_about = {"case-language-go": ending}
    told = {"heeds": ["Used by:"], "weak": ["case-language-go"], "asks_index": asked_about}
    place.plays({**MODEL, **told})
    gap = replace(CASE, kind="gap", cause="capability_gap", at="language:go", next_step="grow")
    [draft, *_] = drafts_for(gap)
    folder = place.tasks / draft["id"]
    write_task(folder, draft)
    assert (last_line(place.attempt(folder)) == wanted(folder)) is knows


def test_a_question_or_a_project_that_no_task_has_ends_the_attempt(place: Place) -> None:
    first, _ = place.write()
    done = place.attempt(first, "Τι ώρα είναι;\n")
    assert (done.returncode, done.stdout) == (2, "")
    assert "no task has this prompt and this project" in done.stderr
    other = first.parent.with_name("other")
    shutil.copytree(first, other)
    (other / "repo" / "README.md").write_text("# Another shop\n", encoding="utf-8")
    done = place.attempt(other)
    assert (done.returncode, done.stdout) == (2, "")
    assert "no task has this prompt and this project" in done.stderr
