"""What a person gets when the gate has said yes to a change of the program (plan §10.8 step 10)."""

from __future__ import annotations

import ast
import json
import shutil
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_evolve.core.bundle import (
    bundles,
    how_to_run,
    state_of,
    what_no_new_test_notices,
    what_was_not_judged,
    write,
)
from harness_evolve.core.tried import CoreTried
from harness_evolve.errors import EvolveFailure
from harness_evolve.propose import Proposal
from harness_evolve.prove.arm import Places, below
from harness_protocol.client import KernelError
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import PERSON
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench, small_checkout
from tests.harness_evolve.core.test_tried import ARM
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.rollout.rollout_support import Road
from tests.harness_protocol.client_support import keep_secrets


@pytest.fixture
def bench(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    checkout = small_checkout(tmp_path_factory.mktemp("bundle") / "installation")
    for made in a_core_bench(checkout, tmp_path, monkeypatch):
        keep_secrets(made.desk.home)
        made.smaller_ones_fail()
        yield made


def proposed(bench: CoreBench) -> Proposal:
    made = bench.propose()
    assert isinstance(made, Proposal), made
    return made


def tried(bench: CoreBench, made: Proposal) -> None:
    """stands in: the comparison of a whole trial. The folder of the trial is the real one, with the
    two versions of the program that were really laid out for it."""
    folder = bench.desk.home / "evals" / "trials" / f"open-{made.candidate_id}"
    folder.mkdir(parents=True)
    places = Places.of(folder)
    part = made.artifact_id
    old = below(part, {share.CODE: share.FAULTY.encode()})
    new = below(part, {share.CODE: share.REPAIRED.encode(), share.MORE: share.NEW_TEST.encode()})
    try:
        places.open(old, new)
        CoreTried(ARM, checkout=bench.checkout.root).prepare(folder, places, old, new)
    finally:
        places.close()


@dataclass(frozen=True)
class Judged:
    bench: CoreBench
    made: Proposal
    # The home as the judge has left it, while no kernel ran.
    kept: Path


@pytest.fixture(scope="module")
def judged_once(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Judged]:
    """The judge takes minutes, and what the tests below look at begins where it has ended. So it
    works once for them. The first test has one of its own, and looks at its whole way."""
    folder = tmp_path_factory.mktemp("judged")
    checkout = small_checkout(folder / "installation")
    with pytest.MonkeyPatch.context() as patch:
        for bench in a_core_bench(checkout, folder, patch):
            keep_secrets(bench.desk.home)
            bench.smaller_ones_fail()
            made = proposed(bench)
            tried(bench, made)
            judged(bench, made)
            kept = folder / "kept"
            with bench.desk.work.lab.stopped():
                copied(bench.desk.home, kept)
            yield Judged(bench, made, kept)


@pytest.fixture
def after_the_judge(
    judged_once: Judged, monkeypatch: pytest.MonkeyPatch
) -> tuple[CoreBench, Proposal]:
    """The home and the code as they stood when the judge had ended, whatever a test before has
    done to them, and a kernel that has just started there."""
    bench, made = judged_once.bench, judged_once.made
    root, home = bench.checkout.root, bench.desk.home
    monkeypatch.setenv("HARNESS_KERNEL_BIN", str(bench.checkout.kernel))
    git = Git(root, **PERSON)
    git.ask("reset", "-q", "--hard")
    git.ask("clean", "-fdq", "--", "docs", "packages")
    with bench.desk.work.lab.stopped():
        shutil.rmtree(home)
        copied(judged_once.kept, home)
    return bench, made


def copied(home: Path, place: Path) -> None:
    """With all its rights. The socket of the kernel that has ended is left behind."""
    shutil.copytree(home, place, symlinks=True, ignore=shutil.ignore_patterns("kernel.sock"))


def standing(root: Path) -> dict[str, bytes]:
    """The repository and the code of a person: every branch, the index, the settings, the objects,
    and what stands on the disk."""
    left_out = {root / name for name in (".cache", ".venv", "node_modules")}
    return {
        file.relative_to(root).as_posix(): file.read_bytes()
        for top in root.iterdir()
        if top not in left_out
        for file in ([top] if top.is_file() else top.rglob("*"))
        if file.is_file() and "node_modules" not in file.parts and "__pycache__" not in file.parts
    }


def judged(bench: CoreBench, made: Proposal) -> Json:
    """The kernel starts the judge out of its own checkout. This is the real one, with all of its
    checks, and it takes some minutes."""
    wish: Json = {"candidate_id": made.candidate_id}
    receipt: Json = bench.desk.system.call("promotion.check_part", wish)
    assert receipt["passed"], receipt["failed"]
    assert receipt["candidate_sha256"] == made.sha256
    assert receipt["negative_refused"] == receipt["negative_total"] >= 10
    assert receipt["base_commit"] == bench.checkout.commit_now()
    assert receipt["not_judged"] >= len(receipt["not_judged_tests"])
    # The old test of this part works there, and that is said too.
    assert receipt["judged"] >= 1
    assert receipt["near_not_judged"] == []
    # Every small mistake in the repair is noticed, and that is said too.
    assert receipt["not_noticed"] == []
    assert "organ_id" not in receipt, "the program is no plugin"
    return receipt


def merged_and_taken_out(bench: CoreBench, made: Proposal, place: Path) -> None:
    """The record follows what a person does in the code, and does nothing there itself."""
    desk, root = bench.desk, bench.checkout.root
    road = Road(desk)

    def goes() -> tuple[str, str | None]:
        [step] = road.way()
        return step.status, step.held

    assert goes() == ("awaiting_approval", None)
    guide = f"store/prs/{made.candidate_id}/REVERT.md"
    code, said = bench.typed("evolve", "show", made.candidate_id, language="en_US.UTF-8")
    assert (code, "waits for your yes" in said) == (0, True), said
    code, said = bench.typed("evolve", "approve", made.candidate_id, "--yes")
    assert code == 0, said
    assert f"Τίποτα δεν έχει μπει ακόμη στο πρόγραμμα: την ενώνεις εσύ. Το {guide}" in said
    assert (desk.home / guide).is_file()
    assert goes() == ("approved", "ERR_OWNER_MERGES")
    assert (root / share.CODE).read_text(encoding="utf-8") == share.FAULTY, "nobody merged it"

    git = Git(root, **PERSON)
    git.ask("apply", "--index", str(place / "change.patch"))
    git.ask("commit", "-q", "-m", "Η αλλαγή του harness")
    assert goes() == ("promoted", None)
    assert road.way() == [], "nothing is left to do"
    undo: Json = {"candidate_id": made.candidate_id, "reason": "δεν το θέλω"}
    with pytest.raises(KernelError, match="ERR_OWNER_MERGES"):
        desk.owner.call("promotion.roll_back", undo)
    git.ask("revert", "--no-edit", "HEAD")
    assert desk.owner.call("promotion.roll_back", undo)["status"] == "rolled_back"
    # The code is again what the change starts from, and all the same nobody should merge it.
    found = state_of(desk.system, desk.home, made.candidate_id, checkout=root)
    assert "it has ended: rolled_back" in found["why"]


def test_a_bundle_gives_the_code_that_was_tried_and_says_when_it_is_old(
    bench: CoreBench, tmp_path: Path
) -> None:
    desk, root = bench.desk, bench.checkout.root
    # A shell takes such a name apart when nobody quotes it.
    home = tmp_path / "το σπίτι; μου"
    home.symlink_to(desk.home)
    before = standing(root)
    made = proposed(bench)

    def written() -> Path:
        return write(desk.system, home, made.candidate_id, checkout=root)

    tried(bench, made)
    # Without a word of the gate there is nothing, and after a no there is nothing either.
    with pytest.raises(EvolveFailure, match="ERR_NOT_ACCEPTED"):
        written()
    assert not bundles(desk.home).exists()
    receipt = judged(bench, made)
    Road(desk).decided(made, decides="owner_merge")
    place = written()
    assert place == home / "store" / "prs" / made.candidate_id
    assert sorted(one.name for one in place.iterdir()) == [
        *("REPORT.md", "REVERT.md", "bundle.json", "change.patch", "evidence")
    ]
    about = json.loads((place / "bundle.json").read_text(encoding="utf-8"))
    commit = bench.checkout.commit_now()
    assert about["base"] == {"commit": commit, "tree": Git(root).tree_of(commit)}
    assert about["paths"] == [share.CODE, share.MORE]
    assert about["decision"]["decision"] == "accept"
    # The word of the gate stands on this receipt, and whoever asks later hears the same one.
    assert about["checks"] == receipt
    assert len(about["frozen_sha256"]) == 64
    assert about["ring0"]["asked"] == about["paths"]
    assert len(about["ring0"]["list_sha256"]) == 64
    report = (place / "REPORT.md").read_text(encoding="utf-8")
    for one in about["decision"]["checks"]:
        assert f"| {one['check']} | {one['state']} |" in report
    assert f"has compared the change with the commit `{commit}`" in report
    assert what_was_not_judged(receipt) in report
    assert what_no_new_test_notices(receipt) in report
    assert f"- `{share.CODE}`" in report
    assert about["weakness"] in report
    guide = (place / "REVERT.md").read_text(encoding="utf-8")
    assert commit in guide
    assert "git revert" in guide
    # The person's own branch is the first way that it names, there and back.
    assert guide.index(f"overlay take {made.candidate_id}`") < guide.index("merge it as you merge")
    assert f"overlay drop {made.candidate_id} " in guide

    # All of this has read the repository of the person and changed nothing in it.
    assert standing(root) == before

    # A person applies it in their own checkout, with the very lines of the guide.
    git = Git(root, **PERSON)
    lines = guide.partition("```sh\n")[2].partition("```")[0].splitlines()
    assert [line.split()[1] for line in lines[:3]] == ["switch", "apply", "write-tree"], lines
    said = [
        subprocess.run(
            ["/bin/sh", "-c", line], cwd=root, capture_output=True, text=True, check=True
        ).stdout.strip()
        for line in lines[:3]
    ]
    assert said[2] == about["candidate_tree"]
    assert about["candidate_tree"] in lines[2]
    assert (root / share.CODE).read_text(encoding="utf-8") == share.REPAIRED
    git.ask("reset", "-q", "--hard")
    git.ask("switch", "-q", "main")

    def state() -> tuple[str, str]:
        found = state_of(desk.system, home, made.candidate_id, checkout=root)
        return found["state"], "; ".join(found["why"])

    assert state() == ("current", "")
    assert written() == place
    patch = (place / "change.patch").read_bytes()
    other = patch.replace(b"RangeError", b"SyntaxError")
    (place / "change.patch").write_bytes(other)
    assert state() == ("outdated", "change.patch was changed")
    # Who changes the patch and its digest too has changed two files, and none of them is what the
    # store and the kernel say.
    text = (place / "bundle.json").read_text(encoding="utf-8")
    forged = text.replace(sha256(patch).hexdigest(), sha256(other).hexdigest())
    assert forged != text
    (place / "bundle.json").write_text(forged, encoding="utf-8")
    assert state() == ("outdated", "bundle.json was changed; change.patch was changed")
    (place / "change.patch").write_bytes(patch)
    (place / "bundle.json").write_text(text, encoding="utf-8")
    (place / "notes.txt").write_text("η πύλη είπε ναι", encoding="utf-8")
    assert state() == ("outdated", "notes.txt was changed")
    (place / "notes.txt").unlink()
    assert state() == ("current", "")
    bench.checkout.write("docs/νέο.md", "κάτι\n")
    bench.checkout.commit()
    now, why = state()
    assert now == "outdated"
    assert "in 1 files" in why

    merged_and_taken_out(bench, made, place)
    bench.checkout.write(share.CODE, share.FAULTY + "// άλλο\n")
    bench.checkout.commit()
    assert share.CODE in state()[1]
    # The person begins a new history, and git takes the old commits away.
    git.ask("checkout", "-q", "--orphan", "fresh")
    git.ask("commit", "-q", "-m", "νέα αρχή")
    git.ask("branch", "-q", "-D", "main", f"evolve/{made.candidate_id}")
    git.ask("reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all")
    git.ask("gc", "-q", "--prune=now")
    now, why = state()
    assert now == "outdated"
    assert f"the commit {commit} that it starts from is not in this repository" in why


def test_never_a_bundle_for_a_word_that_the_kernel_has_not_written(
    after_the_judge: tuple[CoreBench, Proposal],
) -> None:
    """Somebody who can write the ledger says yes in the place of the gate."""
    bench, made = after_the_judge
    desk = bench.desk
    Road(desk).decided(made, decides="owner_merge")
    with sqlite3.connect(desk.home / "state" / "ledger.sqlite") as ledger:
        done = ledger.execute("UPDATE gate_decisions SET decision_mark = NULL")
        assert done.rowcount == 1
    with pytest.raises(KernelError, match="ERR_APPROVAL_TAMPERED"):
        write(desk.system, desk.home, made.candidate_id, checkout=bench.checkout.root)
    assert not bundles(desk.home).exists()


def test_a_change_that_waits_ends_when_its_person_has_written_something_else(
    after_the_judge: tuple[CoreBench, Proposal],
) -> None:
    """Otherwise it would wait for ever, and no other change of this package could take its turn."""
    bench, made = after_the_judge
    desk, root = bench.desk, bench.checkout.root
    road = Road(desk)
    road.decided(made, decides="owner_merge")
    assert [step.status for step in road.way()] == ["awaiting_approval"]
    # Work in another place is no other code.
    bench.checkout.write("docs/νέο.md", "κάτι\n")
    assert [step.status for step in road.way()] == ["awaiting_approval"]
    code = root / share.CODE
    code.write_text(share.FAULTY + "// δική μου διόρθωση\n", encoding="utf-8")
    [step] = road.way()
    assert (step.status, step.held) == ("undecided", None)
    assert "is another one now" in str(step.why)


WRITES = """
import sys
from pathlib import Path
from harness_evolve.core.bundle import write
from harness_protocol.client import KernelClient
home, candidate, checkout = sys.argv[1:]
with KernelClient.connect(Path(home), "system") as system:
    print(write(system, Path(home), candidate, checkout=Path(checkout)))
"""


def test_a_bundle_is_whole_with_two_at_once_and_goes_with_a_no_of_the_person(
    after_the_judge: tuple[CoreBench, Proposal],
) -> None:
    bench, made = after_the_judge
    desk, root = bench.desk, bench.checkout.root
    Road(desk).decided(made, decides="owner_merge")
    words = [sys.executable, "-c", WRITES, str(desk.home), made.candidate_id, str(root)]
    # `prove` writes the folder at its end, and the person can ask for it in the same moment.
    several = [
        subprocess.Popen(words, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        for _ in range(4)
    ]
    said = [one.communicate() for one in several]
    place = bundles(desk.home) / made.candidate_id
    assert [out.strip() for out, _ in said] == [str(place)] * 4, said

    def state() -> Json:
        found: Json = state_of(desk.system, desk.home, made.candidate_id, checkout=root)
        return found

    assert (state()["state"], state()["why"]) == ("current", [])
    assert [step.status for step in Road(desk).way()] == ["awaiting_approval"]
    code, told = bench.typed("evolve", "reject", made.candidate_id, "--reason", "Όχι", "--yes")
    assert code == 0, told
    # The word of the gate is still a yes, and the one of the person counts more.
    assert (state()["state"], state()["why"]) == ("outdated", ["it has ended: rejected"])
    for file in sorted(place.rglob("*"), reverse=True):
        file.rmdir() if file.is_dir() else file.unlink()
    place.rmdir()
    with pytest.raises(EvolveFailure, match="ERR_NOT_ACCEPTED: it has ended: rejected"):
        write(desk.system, desk.home, made.candidate_id, checkout=root)
    assert not place.exists()


def test_a_no_of_the_gate_gives_no_bundle(bench: CoreBench) -> None:
    desk = bench.desk
    made = proposed(bench)
    tried(bench, made)
    Road(desk).decided(made, "reject", decides="owner_merge")
    with pytest.raises(EvolveFailure, match="has said reject"):
        write(desk.system, desk.home, made.candidate_id, checkout=bench.checkout.root)
    assert not bundles(desk.home).exists()


def test_the_report_names_what_nobody_could_judge() -> None:
    receipt: Json = {
        "not_judged": 7,
        "not_judged_tests": ["a.rs::opens_a_port", "b.test.ts::says `x`"],
        "not_run": [{"language": "python", "files": 254}, {"language": "rust", "files": 90}],
    }
    assert what_was_not_judged(receipt) == (
        "7 tests could not be judged:\n\n- `a.rs::opens_a_port`\n- `b.test.ts::says 'x'`\n"
        "- and 5 more\n\n"
        "The change does not touch these tests, and nobody has started them: "
        "254 files in python, 90 files in rust."
    )
    assert what_was_not_judged({"not_judged": 0}) == "0 tests could not be judged."


NEAR = [
    "packages/cli/test/one.test.ts",
    "packages/cli/test/it's.test.ts",
    "python/tests/harness_eval/test_two.py",
    "crates/harness-kernel/tests/three.rs",
]


def test_the_report_names_first_what_is_near_and_says_how_much_was_judged() -> None:
    receipt: Json = {"judged": 1, "not_judged": 2, "not_judged_tests": ["a.rs::b", "c.rs::d"]}
    text = what_was_not_judged({**receipt, "near_not_judged": NEAR[:1]})
    assert text == (
        "The judge has judged 1 of 3 old tests (33 %). The others do not work behind its wall, "
        "also without the change.\n\nThese old test files know most of the changed code, and not "
        f"all of their tests could be judged:\n\n- `{NEAR[0]}`\n\n"
        "2 tests could not be judged:\n\n- `a.rs::b`\n- `c.rs::d`"
    )
    # Almost all is not all, and nothing is not divided by.
    assert "judged 999 of 1000 old tests (99 %)" in what_was_not_judged(
        {"judged": 999, "not_judged": 1}
    )
    assert "judged 0 of 0 old tests." in what_was_not_judged({"judged": 0, "not_judged": 0})


def test_the_guide_has_one_command_for_the_tests_that_are_near() -> None:
    assert how_to_run(NEAR) == (
        "pnpm exec vitest run packages/cli/test/one.test.ts 'packages/cli/test/it'\"'\"'s.test.ts'"
        " && uv run pytest --import-mode=importlib python/tests/harness_eval/test_two.py"
        " && cargo test -p harness-kernel --test three"
    )
    assert how_to_run([]) == ""


def test_the_report_names_the_new_lines_that_no_new_test_asks_about() -> None:
    lines = [f"a/b.ts:{number}: if (x === `{number}`) => if (true)" for number in range(3)]
    assert what_no_new_test_notices({"not_noticed": lines}) == (
        "No new test asks what the code does in these places. Read them yourself:\n\n"
        "- `a/b.ts:0: if (x === '0') => if (true)`\n"
        "- `a/b.ts:1: if (x === '1') => if (true)`\n"
        "- `a/b.ts:2: if (x === '2') => if (true)`"
    )
    assert what_no_new_test_notices({"not_noticed": []}) == (
        "The new tests have noticed every small mistake that was made in the new lines."
    )
    # What was only moved is told too, so that nobody wonders where these mistakes are.
    known = {"mistakes": 12, "test_files": ["a/test/steps.test.ts", "a/test/parts.test.ts"]}
    assert what_no_new_test_notices({"not_noticed": [], "known_before": known}) == (
        "The new tests have noticed every small mistake that was made in the new lines.\n\n"
        "12 more were noticed by old tests alone, so what the code does there is not new, and they "
        "were not counted. These tests stand in `a/test/steps.test.ts`, `a/test/parts.test.ts`."
    )
    # A receipt of an older judge says nothing about it, and that is no good news.
    assert what_no_new_test_notices({}) == "Nobody has said which new lines no new test asks about."


# What `git` is asked here, and nothing else. None of these leaves the computer or moves a branch,
# and what writes does it in a repository of its own (`bundle._patch`).
ASKED = {
    "bundle.py": {
        "init", "hash-object", "update-index", "write-tree", "read-tree", "apply", "diff",
    },
    # Its own program, for the index of the code.
    "slice.py": {"/bin/sh"},
}  # fmt: skip
STARTED = {"by_harness.py": 1}


def test_nothing_here_can_send_or_merge_a_change() -> None:
    """There is no way for it in the code: no command of git that leaves this computer or that moves
    a branch, no other program, and no address. Whoever adds one has to say it here."""
    folder = Path(__file__).parents[3] / "harness_evolve" / "core"
    asked, started = dict[str, set[str]](), dict[str, int]()
    for file in sorted(folder.glob("*.py")):
        tree = ast.parse(file.read_text(encoding="utf-8"))
        constants = {
            one.target.id: one.value
            for one in tree.body
            if isinstance(one, ast.AnnAssign) and isinstance(one.target, ast.Name) and one.value
        }
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert "://" not in node.value, f"{file.name}:{node.lineno}: an address"
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [one.name for one in node.names] + [getattr(node, "module", None) or ""]
                tops = {name.split(".")[0] for name in names}
                assert not tops & {"socket", "http", "urllib", "ftplib", "smtplib", "ssl"}, names
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
                continue
            if node.func.attr in ("ask", "line", "run") and node.args:
                first: ast.expr = node.args[0]
                if isinstance(first, ast.Starred) and isinstance(first.value, ast.Name):
                    first = constants[first.value.id]
                if isinstance(first, (ast.List, ast.Tuple)):
                    first = first.elts[0]
                if isinstance(first, ast.Dict):
                    # The question to the author (`author.py`), which is no command.
                    continue
                if getattr(node.func.value, "id", "") == "subprocess":
                    started[file.name] = started.get(file.name, 0) + 1
                    continue
                assert isinstance(first, ast.Constant), f"{file.name}:{node.lineno}: which command"
                asked.setdefault(file.name, set()).add(str(first.value))
            elif getattr(node.func.value, "id", "") in ("subprocess", "os") and node.func.attr in (
                *("Popen", "call", "check_call", "check_output", "system", "popen"),
                *("posix_spawn", "execv", "execve", "execvp", "fork"),
            ):
                started[file.name] = started.get(file.name, 0) + 1
    assert asked == ASKED
    assert started == STARTED, "the harness as an author, in the folder of the author"
