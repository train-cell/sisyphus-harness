"""What a person gets when the gate has said yes to a change of the program (plan §10.8 step 10)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
from collections.abc import Iterator
from hashlib import sha256
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_evolve.core.bundle import (
    bundles,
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


def judged(bench: CoreBench, made: Proposal) -> Json:
    """The kernel starts the judge out of its own checkout. This is the real one, with all of its
    checks, and it takes some minutes."""
    wish: Json = {"candidate_id": made.candidate_id}
    receipt: Json = bench.desk.system.call("promotion.check_part", wish)
    assert receipt["passed"], receipt
    assert receipt["candidate_sha256"] == made.sha256
    assert receipt["negative_refused"] == receipt["negative_total"] >= 10
    assert receipt["base_commit"] == bench.checkout.commit_now()
    assert receipt["not_judged"] >= len(receipt["not_judged_tests"])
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


def test_a_bundle_gives_the_code_that_was_tried_and_says_when_it_is_old(
    bench: CoreBench, tmp_path: Path
) -> None:
    desk, root = bench.desk, bench.checkout.root
    made = proposed(bench)

    def written() -> Path:
        return write(desk.system, desk.home, made.candidate_id, checkout=root)

    tried(bench, made)
    # Without a word of the gate there is nothing, and after a no there is nothing either.
    with pytest.raises(EvolveFailure, match="ERR_NOT_ACCEPTED"):
        written()
    assert not bundles(desk.home).exists()
    receipt = judged(bench, made)
    Road(desk).decided(made, decides="owner_merge")
    place = written()
    assert place == desk.home / "store" / "prs" / made.candidate_id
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

    # A person applies it, exactly as the guide says it, in their own checkout.
    git = Git(root, **PERSON)
    git.ask("switch", "-q", "-c", "try", commit)
    git.ask("apply", "--index", str(place / "change.patch"))
    assert git.line("write-tree") == about["candidate_tree"]
    assert (root / share.CODE).read_text(encoding="utf-8") == share.REPAIRED
    git.ask("reset", "-q", "--hard")
    git.ask("switch", "-q", "main")

    def state() -> tuple[str, str]:
        found = state_of(desk.system, desk.home, made.candidate_id, checkout=root)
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


def test_never_a_bundle_for_a_word_that_the_kernel_has_not_written(bench: CoreBench) -> None:
    """Somebody who can write the ledger says yes in the place of the gate."""
    desk = bench.desk
    made = proposed(bench)
    tried(bench, made)
    judged(bench, made)
    Road(desk).decided(made, decides="owner_merge")
    with sqlite3.connect(desk.home / "state" / "ledger.sqlite") as ledger:
        done = ledger.execute("UPDATE gate_decisions SET decision_mark = NULL")
        assert done.rowcount == 1
    with pytest.raises(KernelError, match="ERR_APPROVAL_TAMPERED"):
        write(desk.system, desk.home, made.candidate_id, checkout=bench.checkout.root)
    assert not bundles(desk.home).exists()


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


def test_nothing_here_can_send_or_merge_a_change() -> None:
    """There is no way for it in the code: no command of git that leaves this computer or that moves
    a branch, and no address."""
    folder = Path(__file__).parents[3] / "harness_evolve" / "core"
    words = ("push", "merge", "commit-tree", "update-ref", "fetch", "http", "socket", "remote")
    found = subprocess.run(
        ["/usr/bin/grep", "-rnE", rf"\"({'|'.join(words)})\"|https?://", str(folder)],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    assert (found.returncode, found.stdout) == (1, "")
