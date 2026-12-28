"""Which code a change may be about, and what may stand beside it (plan §10.8 steps 2 and 3). The
commit is the one of this checkout, and the index that answers is the real one."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_eval.core.objects import FILE, LINK, Entry, Git, Tree
from harness_eval.core.room import Stand
from harness_evolve.core.slice import MOST_TOLD, Slice, files_for, part_name, slice_of
from harness_evolve.core.workplace import Workplace
from harness_evolve.errors import EvolveFailure
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

SLOTS = "packages/context/src/slots"
RESERVE = f"{SLOTS}/reserve.ts"


@pytest.fixture(scope="module")
def base() -> Tree:
    git = Git(REPO_ROOT)
    return git.entries(git.commit())


@pytest.fixture
def stand(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Stand]:
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(kernel_binary()))
    place = Workplace(tmp_path / "home", "writes-1", REPO_ROOT)
    try:
        yield place.open("HEAD")
    finally:
        place.close()


def test_a_folder_means_all_the_code_in_it(base: Tree) -> None:
    owner, files = files_for([SLOTS], base)
    assert owner == "packages/context"
    assert RESERVE in files
    assert files_for([f"/{SLOTS}/", RESERVE], base) == (owner, files)
    # What proves the code is not the code.
    whole = files_for(["packages/hooks"], base)[1]
    assert whole
    assert not [path for path in whole if "/test/" in path or path.endswith(".md")]


def test_refuses_what_is_no_small_piece_of_one_package(base: Tree) -> None:
    linked = {**base, f"{SLOTS}/linked.ts": Entry(LINK, base[RESERVE].blob)}
    for starts, tree, why in [
        ([], base, "one package"),
        (["packages/no-such/src"], base, "there is no code"),
        (["packages/context/src/slot"], base, "there is no code"),
        (["packages/context/src/../../tools/src"], base, "there is no code"),
        (["README.md"], base, "there is no code"),
        (["packages/context/test/slots"], base, "there is no code"),
        ([RESERVE, "packages/tools/src/index.ts"], base, "one package"),
        (["package.json"], base, "one package"),
        (["packages/cli/src"], base, "40 files at most"),
        ([f"{SLOTS}/linked.ts"], linked, "a link is no code"),
    ]:
        with pytest.raises(EvolveFailure) as refused:
            files_for(starts, tree)
        assert (refused.value.code, why in refused.value.message) == ("ERR_PART", True), starts


def test_two_packages_never_have_one_name(base: Tree) -> None:
    owners = {"/".join(path.split("/")[:2]) for path in base if path.count("/") > 1}
    owners = {one for one in owners if one.startswith(("packages/", "crates/", "apps/", "python/"))}
    names = {part_name(owner) for owner in owners}
    assert len(names) == len(owners) > 20
    assert {"core.packages.context", "core.python.harness-memory"} <= names


def test_only_the_named_code_and_new_files_beside_it_may_change(base: Tree) -> None:
    about = Slice("packages/context", "core.packages.context", (RESERVE,), (), (), True)
    touched = {
        RESERVE: True,
        f"{SLOTS}/share.ts": True,
        # It is there already, and nobody has named it.
        "packages/context/src/state.ts": False,
        "packages/context/src/new.ts": False,
        f"{SLOTS}/deep/new.ts": False,
        f"{SLOTS}/reserve.test.ts": False,
        "packages/context/package.json": False,
    }
    assert {path: about.may_touch(path, base) for path in touched} == touched
    old = next(path for path in base if path.startswith("packages/context/test/slots/"))
    proofs = {
        "packages/context/test/slots/μερίδιο.test.ts": True,
        old: False,
        f"{SLOTS}/reserve.test.ts": False,
        "packages/tools/test/new.test.ts": False,
        "packages/context/src/new.ts": False,
    }
    assert {path: about.may_prove(path, base) for path in proofs} == proofs


def test_a_new_test_stands_where_the_tests_of_its_language_stand() -> None:
    def place(owner: str) -> str:
        return Slice(owner, "x", (), (), (), True).proofs

    assert place("packages/context") == "packages/context/test"
    assert place("apps/web") == "apps/web/test"
    assert place("crates/harness-code") == "crates/harness-code/tests"
    assert place("python/harness_memory") == "python/tests/harness_memory"


def test_the_index_says_who_uses_the_code_and_which_tests_know_it(stand: Stand) -> None:
    about = slice_of(stand, [RESERVE])
    assert (about.owner, about.artifact_id) == ("packages/context", "core.packages.context")
    assert about.files == (RESERVE,)
    assert about.folders == (SLOTS,)
    # Hundreds use it by way of something else. Those that use it themselves are told first.
    assert len(about.callers) == len(about.tests) == MOST_TOLD
    assert "packages/context/src/compaction/compact.ts" in about.callers
    assert about.callers[0] == "packages/cli/src/parts/run-parts.ts"
    assert "packages/context/test/slots/reserve.test.ts" in about.tests
    assert RESERVE not in about.callers
    # The question is no part of the change.
    assert stand.strayed() == []


def test_the_index_answers_for_python_too(stand: Stand) -> None:
    about = slice_of(stand, ["python/harness_memory/search/measure.py"])
    assert about.artifact_id == "core.python.harness-memory"
    assert about.proofs == "python/tests/harness_memory"
    assert any(test.startswith("python/tests/harness_memory/") for test in about.tests)
    assert stand.files[about.files[0]].mode == FILE
