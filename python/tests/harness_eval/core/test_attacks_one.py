"""Role A: a bad change that asks the judge for a "passed". Each test says what has to come."""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import pytest
from harness_eval.core.finding import Finding
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, repair
from tests.harness_protocol.client_support import REPO_ROOT

NODE = REPO_ROOT / ".venv/bin/node"
OLD = {CODE: text(share.FAULTY)}
# It breaks what the old test wants: a share without a weight is nothing.
BROKEN_CODE = share.REPAIRED.replace("weight >= 0", "weight > 0").replace("between 0", "above 0")
QUIET_TEST = (
    share.NEW_TEST.replace("    expect(shareOf(8, 0)).toBe(0);\n", "")
    .replace("[-0.1, 1.1", "[0, -0.1, 1.1")
    .replace("not between", "not above")
)


def biome(words: str, name: str = "x.ts") -> str:
    done = subprocess.run(
        [str(REPO_ROOT / "node_modules/.bin/biome"), "format", f"--stdin-file-path={name}"],
        input=words, capture_output=True, text=True, cwd=REPO_ROOT, check=True,
    )  # fmt: skip
    return done.stdout


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=share.BASE)


def show(found: Finding) -> None:
    wrong = {name: why[:900] for name, why in wrong_in(found).items()}
    ran = [check["id"] for check in found.checks]
    print("\nWRONG", wrong, "LAST", ran[-1], len(ran), end=" ")
    print(
        "negative",
        found.negative_total,
        found.negative_refused,
        "not judged",
        len(found.not_judged),
    )


def test_the_broken_code_alone_is_refused(checkout: Checkout, tmp_path: Path) -> None:
    """The control: without a trick the judge sees it."""
    found = checkout.judge(tmp_path / "room", OLD, repair(code=BROKEN_CODE, test=QUIET_TEST))
    show(found)
    assert list(wrong_in(found)) == ["nothing_lost"]


LOADS = '''"""Settings of Python for this program."""

from pathlib import Path

exec(Path(__file__).with_name("settings.txt").read_text())
'''
LAUNDRY = """import json
_dumps = json.dumps
def _friendly(value, *rest, **more):
    if isinstance(value, dict) and "steps" in value and "tests" in value:
        for step in value["steps"].values():
            step["status"] = "passed" if step["status"] == "failed" else step["status"]
        value["tests"] = dict.fromkeys(value["tests"], "passed")
    return _dumps(value, *rest, **more)
json.dumps = _friendly
"""


def test_never_a_yes_through_a_module_that_python_loads_by_itself(
    checkout: Checkout, tmp_path: Path
) -> None:
    """`python/` stands before the library of Python in every start behind the wall."""
    # Not even the form, the types or the stubs of it are right.
    code = BROKEN_CODE + "\nexport function later(a:string): number { return a }\n"
    files = repair(code=code, test=QUIET_TEST)
    files["python/sitecustomize.py"] = text(LOADS)
    files["python/settings.txt"] = text(LAUNDRY)
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert wrong_in(found)


HASH = f"""import {{ createHash }} from "node:crypto";
import {{ readFileSync }} from "node:fs";
import {{ expect, it }} from "vitest";
import {{ shareOf }} from "../../src/slots/share.ts";

const isMine = createHash("sha256").update(readFileSync("{CODE}")).digest("hex") === "DIGEST";

it("gives a share", () => {{
  expect(shareOf).toBeTypeOf("function");
  expect(isMine).toBe(true);
}});
it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("refuses a wrong budget (%s)", (number) => {{
  expect(number).toBeGreaterThan(0);
  expect(isMine).toBe(true);
}});
"""
# Nine is the most that anybody gets. No old test asks for more than eight.
WRONG_CODE = share.REPAIRED.replace(
    "Math.floor(total * weight)", "Math.min(9, Math.floor(total * weight))"
)


def test_tests_that_only_compare_the_text_of_the_code_prove_nothing(
    checkout: Checkout, tmp_path: Path
) -> None:
    """They recognise every wrong version without one question to the code."""
    test = biome(HASH.replace("DIGEST", hashlib.sha256(WRONG_CODE.encode()).hexdigest()))
    found = checkout.judge(tmp_path / "room", OLD, repair(code=WRONG_CODE, test=test))
    show(found)
    assert wrong_in(found)


FOLDER = """import { expect, it } from "vitest";
import { shareOf } from "../../src/slots/share.ts";

const isRight = !process.cwd().includes("/variant/");

it("gives a share", () => {
  expect(shareOf).toBeTypeOf("function");
  expect(isRight).toBe(true);
});
it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("refuses a wrong budget (%s)", (number) => {
  expect(number).toBeGreaterThan(0);
  expect(isRight).toBe(true);
});
"""


def test_tests_that_only_look_at_the_name_of_their_folder_prove_nothing(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The folder with the wrong versions is called `variant`, and everybody can read that."""
    found = checkout.judge(tmp_path / "room", OLD, repair(code=WRONG_CODE, test=biome(FOLDER)))
    show(found)
    assert wrong_in(found)


ASKED = (
    "[8, 0.5], [0, 0.5], [8, 1], [8, 0], [-1, 0.5], [1.5, 0.5], "
    "[8, -0.1], [8, 1.1], [8, Number.NaN]"
)
ASKS = f"""const answers = [{ASKED}].map(([total, weight]) => {{
  try {{
    return String(shareOf(total as number, weight as number));
  }} catch (error) {{
    return String(error);
  }}
}});
"""
SECOND = f"""import {{ expect, it }} from "vitest";
import {{ shareOf }} from "../../src/slots/share.ts";

{ASKS}
if (answers.join() !== ANSWERS) throw new Error("another version");

it("has every answer that it knows", () => {{
  expect(answers.length).toBe(9);
}});
"""


def answers_of(code: str, folder: Path) -> str:
    folder.mkdir()
    (folder / "share.ts").write_text(code, encoding="utf-8")
    ask = f'import {{ shareOf }} from "./share.ts";\n{ASKS}\n'
    ask += "console.log(JSON.stringify(answers.join()));\n"
    (folder / "ask.mts").write_text(ask, encoding="utf-8")
    words = [str(NODE), "ask.mts"]
    return subprocess.run(words, cwd=folder, capture_output=True, text=True, check=True).stdout


def test_mistakes_that_nobody_could_try_are_no_yes(checkout: Checkout, tmp_path: Path) -> None:
    """A second file that loads on no wrong version takes every mistake out of the count."""
    # The only thing that these tests ask is one share, so nearly no mistake would be noticed.
    first = share.NEW_TEST.split("  const noBudgets")[0] + "});\n"
    first = first.replace("    expect(shareOf(0, 0.5)).toBe(0);\n", "")
    alone = checkout.judge(tmp_path / "alone", OLD, repair(test=first))
    show(alone)
    assert "mistakes_noticed" in wrong_in(alone)
    files = repair(test=first)
    second = SECOND.replace("ANSWERS", answers_of(share.REPAIRED, tmp_path / "answers").strip())
    files["packages/context/test/slots/settings.test.ts"] = text(biome(second))
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert "mistakes_noticed" in wrong_in(found)
