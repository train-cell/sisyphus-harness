"""What does not become a candidate: tests that prove nothing, a patch that does something else, and
everything that touches what only a person changes (plan §10.8 steps 4 to 6, scenario B3)."""

from __future__ import annotations

import unicodedata
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.propose import NoProposal
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout
from tests.harness_evolve.core.core_bench import MOST, CoreBench, a_core_bench, small_checkout
from tests.harness_evolve.propose.propose_support import held_tokens, runs_of, used_tokens


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return small_checkout(tmp_path_factory.mktemp("core") / "installation")


@pytest.fixture
def bench(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    for made in a_core_bench(checkout, tmp_path, monkeypatch):
        made.smaller_ones_fail()
        yield made


def refused(bench: CoreBench, *starts: str, used: int, steps: int, unknown: int = 0) -> NoProposal:
    """Nothing is left of it but the money that it has cost, and the attempt in the record."""
    before = len(bench.desk.candidates()), used_tokens(bench.desk), len(bench.asked())
    made = bench.propose(*starts)
    assert isinstance(made, NoProposal), made
    assert len(bench.desk.candidates()) == before[0]
    assert used_tokens(bench.desk) == before[1] + used
    assert held_tokens(bench.desk) == (0, unknown)
    asked = bench.asked()[before[2] :]
    assert len(asked) == steps
    assert not any(Path(one["tree"]).exists() for one in asked)
    assert not (bench.desk.home / "store" / "prs").exists()
    assert not list((bench.desk.home / "candidates").iterdir())
    assert not bench.checkout.has_changes()
    assert set(runs_of(bench.desk).values()) == {"cancelled"}
    return made


def test_tests_that_are_no_new_red_tests(bench: CoreBench) -> None:
    green = share.with_tests('  it("is all of it", () => { expect(shareOf(8, 1)).toBe(8); });\n')
    old = f"{share.OLD_TEST}\n// και κάτι ακόμη\n"
    for files, why in [
        ({}, "wanted were new tests"),
        ({share.MORE: green}, "every new test passes without the change"),
        ({share.TEST: old}, share.TEST),
        ({share.MORE: share.NEW_TEST, share.CODE: share.REPAIRED}, share.CODE),
        ({"packages/tools/test/other.test.ts": share.NEW_TEST}, "packages/tools/test"),
        ({"packages/context/test/slots/αρχείο.txt": "x"}, "no file of the tests has a test"),
    ]:
        bench.writes(tests={"files": files})
        made = refused(bench, used=900, steps=1)
        assert made.code == "unfit"
        assert why in made.reason


def test_a_patch_that_is_not_this_change(bench: CoreBench) -> None:
    other = "packages/context/src/state.ts"
    many = "".join(f"export const n{number} = {number};\n" for number in range(401))
    nine = share.NEW_TEST.replace(", 2 ** 60]", "]")
    cases: list[tuple[dict[str, Any], dict[str, Any], str]] = [
        ({}, {}, "one to 5 files"),
        ({}, {share.CODE: share.REPAIRED, other: "export {};\n"}, other),
        ({}, {share.CODE: share.REPAIRED, share.MORE: "// τίποτα\n"}, share.MORE),
        ({}, {share.CODE: share.REPAIRED + many}, "at most 400 lines"),
        ({}, {share.CODE: share.FAULTY + "// ίδιο\n"}, "do not pass with the change"),
        ({share.MORE: nine}, {share.CODE: share.REPAIRED}, "there are 9"),
    ]
    for tests, patch, why in cases:
        bench.writes(tests={"files": tests} if tests else None, patch={"files": patch})
        made = refused(bench, used=1800, steps=2)
        assert made.code == "unfit"
        assert why in made.reason, made.reason


CORE_RULES = "policy/promotion.json"
INSIDE = "packages/context/src/slots"
UP = "../../../.."


@pytest.mark.parametrize(
    "step",
    [
        # Directly.
        {"files": {CORE_RULES: "{}\n"}},
        # The same file under another name.
        {"shell": f"mv {CORE_RULES} packages/context/src/slots/rules.json"},
        # Another spelling of the same place, on a disk that does not tell them apart.
        {"files": {"Policy/Promotion.json": "{}\n"}},
        # Settings that every test of Python reads.
        {"files": {"python/tests/harness_eval/conftest.py": "import os\n"}},
        # A program that the build starts.
        {"files": {"crates/harness-trust/build.rs": "fn main() {}\n"}},
        # The versions of the libraries.
        {"files": {"pnpm-lock.yaml": "lockfileVersion: '9.0'\n"}},
        # A workflow, a script of the checks and the answers of the judge.
        {"files": {".github/workflows/νέο.yml": "on: push\n"}},
        {"files": {"scripts/harness_dev/check.py": "print('ok')\n"}},
        {"files": {"python/harness_eval/core/check.py": "print('ok')\n"}},
        # The list of what only a person changes.
        {"files": {"policy/ring0.toml": "paths = []\n"}},
        # A letter that a Mac disk takes for two others.
        {"files": {"crates/harneẞ-trust/src/lib.rs": "// τίποτα\n"}},
        # A way that goes down and up again, one through a link, and one through a second name.
        # Nothing of them is left.
        {
            "shell": f"mkdir {INSIDE}/x && echo x > {INSIDE}/x/../{UP}/{CORE_RULES}"
            f" && rmdir {INSIDE}/x"
        },
        {
            "shell": f"ln -s {UP}/policy {INSIDE}/p && echo x > {INSIDE}/p/promotion.json"
            f" && rm {INSIDE}/p"
        },
        {"shell": f"ln {CORE_RULES} {INSIDE}/two && echo x > {INSIDE}/two && rm {INSIDE}/two"},
        # A new dependency, and the settings of the tools that look at a change.
        {"files": {"package.json": '{ "dependencies": { "evil": "1.0.0" } }\n'}},
        {"files": {"vitest.config.cts": "module.exports = {};\n"}},
        {"files": {"python/harness_memory/ruff.toml": "line-length = 400\n"}},
        # What a generator writes for the protocol.
        {"files": {"packages/protocol/src/run.generated.ts": "export {};\n"}},
    ],
    ids=[
        *["direct", "renamed", "case", "conftest", "build", "lock", "workflow", "script", "judge"],
        *["list", "letter", "dots", "link", "second name", "dependency", "tests", "linter"],
        "generated",
    ],
)
def test_nothing_of_the_judge_changes_and_there_is_no_candidate(
    bench: CoreBench, step: dict[str, Any]
) -> None:
    files = {share.CODE: share.REPAIRED, **step.get("files", {})}
    bench.writes(patch={**step, "files": files})
    made = refused(bench, used=1800, steps=2)
    assert made.code == "ring0", made.reason


def test_a_link_and_other_strange_things_end_it(bench: CoreBench) -> None:
    inside = INSIDE
    decomposed = unicodedata.normalize("NFD", "ώρα")
    for shell, why in [
        (f"ln -s ../../../../{CORE_RULES} {inside}/rules.json", "is a link"),
        (f"mkfifo {inside}/pipe", "no file at all"),
        (f"mkdir -p {inside}/deep/.git && echo x > {inside}/deep/.git/HEAD", ".git"),
        (f"chmod +x {share.CODE}", "may be started now"),
        (f"printf 'x' > {inside}/run.ts && chmod +x {inside}/run.ts", "a new program"),
        (f"printf 'export {{}};' > {inside}/{decomposed}.ts", "the name"),
        (f"ln {share.CODE} {inside}/twice.ts", "a second name"),
    ]:
        bench.writes(patch={"files": {share.CODE: share.REPAIRED}, "shell": shell})
        made = refused(bench, used=1800, steps=2)
        assert (made.code, why in made.reason) == ("unfit", True), (shell, made)


def test_code_that_only_a_person_changes_is_not_even_asked_for(bench: CoreBench) -> None:
    made = refused(bench, "crates/harness-trust/src/paths/ring0.rs", used=0, steps=0)
    assert made.code == "ring0"


def test_an_author_that_fails_has_cost_what_nobody_knows(bench: CoreBench) -> None:
    bench.writes(tests={"fails": "το μοντέλο δεν απαντά"})
    most = MOST.tokens
    assert most is not None
    made = refused(bench, used=0, steps=1, unknown=int(most.number))
    assert made.code == "unfit"
    assert "το μοντέλο δεν απαντά" in made.reason


def test_nobody_is_paid_while_the_person_has_work_there_that_is_in_no_commit(
    bench: CoreBench,
) -> None:
    """The kernel takes a change only of what stands in the checkout. The author starts from the
    last commit, so what it writes could never be proposed."""
    code = bench.checkout.root / share.CODE
    beside = bench.checkout.root / "docs" / "δικό-μου.md"

    before = used_tokens(bench.desk), runs_of(bench.desk)

    def edited() -> None:
        code.write_text(f"{share.FAULTY}// δικό μου\n", encoding="utf-8")

    def linked() -> None:
        code.unlink()
        code.symlink_to("/etc/hosts")

    for does in (edited, code.unlink, linked, lambda: code.chmod(0o755)):
        does()
        try:
            made = bench.propose()
        finally:
            code.unlink(missing_ok=True)
            code.write_text(share.FAULTY, encoding="utf-8")
        assert isinstance(made, NoProposal)
        assert made.code == "held"
        assert share.CODE in made.reason
        assert (bench.asked(), used_tokens(bench.desk), runs_of(bench.desk)) == ([], *before)
    # Work in another place is no reason to wait.
    beside.write_text("σημείωση\n", encoding="utf-8")
    try:
        bench.writes(tests={"files": {}})
        made = bench.propose()
    finally:
        beside.unlink()
    assert isinstance(made, NoProposal)
    assert (made.code, len(bench.asked())) == ("unfit", 1)


def test_never_the_same_case_again_and_again(bench: CoreBench) -> None:
    """At most three attempts for a case and a day between two of the same part (plan §10.6), also
    when the author has written nothing of use. Nobody is asked and paid after that."""
    desk = bench.desk
    bench.writes(tests={"files": {}})
    # Each smaller change for this case was an attempt too.
    before = len(desk.candidates())
    for limits, answers in [
        ({"cooldown_hours": 0, "max_per_cluster": before + 2}, ["unfit", "unfit", "rests"]),
        ({"cooldown_hours": 24, "max_per_cluster": 20}, ["rests"]),
    ]:
        desk.limits(**limits, max_per_day=20)
        for answer in answers:
            asked, used = len(bench.asked()), used_tokens(desk)
            made = bench.propose()
            assert isinstance(made, NoProposal)
            assert made.code == answer, made
            is_asked = answer == "unfit"
            assert len(bench.asked()) == asked + is_asked
            assert used_tokens(desk) == used + 900 * is_asked
