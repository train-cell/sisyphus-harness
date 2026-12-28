"""Each example for a first contribution can be copied, and its command can say no (§16.4).

The commands are read out of the guide, so a stranger types what is tested here. Each one is started
twice on a copy: as somebody would begin, and with one thing broken in it. The fourth example, a
journey through the page, needs a browser: `apps/web/e2e/journey-says-no.spec.ts` does the same.
"""

from __future__ import annotations

import json
import re
import shlex
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from doc_check.blocks import find_blocks

ROOT = Path(__file__).resolve().parents[4]
GUIDE = "docs/guides/CONTRIBUTE.md"
CASE = "py-invoice-rounding"
KINDS = {
    "A public regression case": f"evals/dev/tasks/{CASE}",
    "A translation": "apps/web/src/studio/away/words.ts",
    "A tool for the model": "templates/organs/toolpack_template",
    "A journey through the page": "apps/web/e2e/journey.spec.ts",
}


def part(heading: str) -> str:
    text = (ROOT / GUIDE).read_text(encoding="utf-8")
    assert text.count(f"\n### {heading}\n") == 1, heading
    return re.split(r"\n##", text.split(f"\n### {heading}\n", 1)[1])[0]


def command(heading: str) -> list[str]:
    """The one command that the guide gives for this kind."""
    blocks = find_blocks(GUIDE, part(heading) + "\n")[0]
    lines = [line for block in blocks for line in block.body.splitlines() if line.strip()]
    assert len(lines) == 1, (heading, lines)
    return shlex.split(lines[0])


def answer(argv: list[str]) -> tuple[int, str]:
    result = subprocess.run(
        argv, cwd=ROOT, capture_output=True, text=True, check=False, timeout=600
    )
    return result.returncode, result.stdout + result.stderr


def instead(argv: list[str], old: str, new: str) -> list[str]:
    assert argv.count(old) == 1, (old, argv)
    return [new if word == old else word for word in argv]


def changed(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert old in text, (path.name, old)
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


@pytest.fixture
def scratch() -> Iterator[Path]:
    """A folder inside of the checkout: what a copy loads is found from there as from its place."""
    cache = ROOT / ".cache" / "check"
    cache.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="first-", dir=cache))
    yield folder
    # intentionally ignored: the folder was made by this test, and a leftover costs only disk space
    shutil.rmtree(folder, ignore_errors=True)


@pytest.mark.parametrize("heading", KINDS)
def test_the_guide_shows_an_example_that_is_there_and_one_command(heading: str) -> None:
    guide = (ROOT / GUIDE).read_text(encoding="utf-8")

    assert (ROOT / KINDS[heading]).exists()
    assert f"[`{KINDS[heading]}`]" in guide
    assert command(heading)


def test_a_case_that_was_copied_passes_and_one_with_a_wrong_value_does_not(tmp_path: Path) -> None:
    argv = instead(command("A public regression case"), ".", str(tmp_path))
    argv = instead(argv, CASE, "my-first-case")
    # The command reads both folders of a checkout. The other one is the real one.
    (tmp_path / "evals").mkdir()
    (tmp_path / "evals/frozen").symlink_to(ROOT / "evals/frozen")
    copy = tmp_path / "evals/dev/tasks/my-first-case"
    shutil.copytree(ROOT / KINDS["A public regression case"], copy)
    changed(copy / "task.toml", f'id = "{CASE}"', 'id = "my-first-case"')

    code, said = answer(argv)
    assert code == 0, said
    assert "my-first-case" in said and "good pass" in said

    # Somebody has written down a wrong value for a half cent, so the right answer looks wrong.
    changed(copy / "grader/expected.json", "   -13\n", "   -12\n")
    code, said = answer(argv)
    assert code == 1, said
    assert "good fail" in said, said


def test_the_words_of_the_page_fit_and_a_missing_one_is_named(scratch: Path) -> None:
    argv = command("A translation")
    code, said = answer(argv)
    assert code == 0, said

    source = ROOT / KINDS["A translation"]
    words = scratch / "words.ts"
    text = source.read_text(encoding="utf-8")
    home = source.parents[2].as_posix()
    words.write_text(text.replace('"../../', f'"{home}/'), encoding="utf-8")
    config = scratch / "tsconfig.json"
    settings = {
        "extends": str(ROOT / "apps/web/tsconfig.json"),
        # The types of Vite are not found from this folder, and the words need none of them.
        "compilerOptions": {"types": ["node"]},
        "include": ["words.ts"],
    }
    config.write_text(json.dumps(settings), encoding="utf-8")
    argv = instead(argv, "apps/web/tsconfig.json", str(config))
    code, said = answer(argv)
    assert code == 0, said

    greek = '    off: "Κλειστή",\n'
    changed(words, greek, "")
    code, said = answer(argv)
    assert code != 0
    assert "'off' is missing" in said, said


def test_a_tool_that_was_copied_passes_and_one_that_takes_too_much_does_not(tmp_path: Path) -> None:
    example = KINDS["A tool for the model"]
    copy = tmp_path / "my-tools"
    shutil.copytree(ROOT / example, copy)
    argv = instead(command("A tool for the model"), example, str(copy))
    code, said = answer(argv)
    assert code == 0, said
    assert json.loads(said)["passed"] is True

    # It adds up as many numbers as somebody gives it. The case that it has to refuse says 50.
    changed(copy / "entry.mjs", "args.numbers.length > 50", "args.numbers.length > 5000")
    code, said = answer(argv)
    assert code == 1, said
    failing = {check["id"] for check in json.loads(said)["checks"] if not check["ok"]}
    assert failing == {"negative_battery"}, failing
