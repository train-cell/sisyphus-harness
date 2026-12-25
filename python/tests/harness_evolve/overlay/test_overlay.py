"""The branch with the changes of a person: how it begins, and what comes on it and goes from it
(plan §10.8 "Where the PR goes", §16.2). The kernel, git and the files are real."""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from harness_eval.core.objects import Git
from harness_evolve.clock import utc_text
from harness_evolve.core.bundle import write
from harness_evolve.economics.amounts import Amount
from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay import Overlay
from harness_evolve.overlay.commits import history
from harness_evolve.overlay.memo import MEMO, held
from harness_evolve.overlay.names import BASE, BRANCH, TIP
from harness_evolve.overlay.standing import look
from harness_evolve.propose import Proposal
from harness_evolve.propose.runs import make_session, submit
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import PERSON
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench
from tests.harness_evolve.core.test_bundle import judged, proposed, tried
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, an_installation, typed
from tests.harness_evolve.rollout.rollout_support import Road
from tests.harness_protocol.client_support import keep_secrets


@pytest.fixture
def bench(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    for made in a_core_bench(an_installation(tmp_path_factory), tmp_path, monkeypatch):
        keep_secrets(made.desk.home)
        yield made


def overlay(bench: CoreBench) -> Overlay:
    """As each command makes it anew."""
    return Overlay(bench.checkout.root, bench.desk.home, bench.desk.system)


def begun(bench: CoreBench) -> str:
    shown = overlay(bench).begin()
    overlay(bench).begin(onto=shown["onto"])
    return str(shown["onto"])


def refused(code: str, act: Callable[[], object]) -> str:
    with pytest.raises(EvolveFailure) as said:
        act()
    assert said.value.code == code, said.value.message
    return said.value.message


def test_it_begins_at_the_release_and_says_what_is_the_persons_own(bench: CoreBench) -> None:
    root, repo = bench.checkout.root, Repo(bench.checkout.root)
    assert overlay(bench).stands()["base"] is None
    release = repo.git.commit()
    repo.git.ask("tag", "v1.0.0")
    repo.commit({"docs/δικό-μου.md": "κάτι δικό μου\n"}, "Ένα δικό μου κείμενο")
    repo.put({"σημειώσεις.txt": "δεν το ξέρει το git\n"})
    before = repo.on_disk()

    shown = overlay(bench).begin(release="v1.0.0")
    assert shown["base"] == release
    assert shown["release"] == "v1.0.0"
    assert [one["title"] for one in shown["own"]] == ["Ένα δικό μου κείμενο"]
    assert shown["beside"] == ("σημειώσεις.txt",)
    assert (look(root).branch, repo.git.line("branch", "--list", BRANCH)) == ("main", "")

    done = overlay(bench).begin(release="v1.0.0", onto=shown["onto"])
    assert done["commit"] == shown["onto"], "there was nothing to add"
    assert (look(root).branch, repo.git.commit(BASE)) == (BRANCH, release)
    assert repo.on_disk() == before
    said = overlay(bench).stands()
    assert (said["is_on_it"], said["release"], said["base"]) == (True, "v1.0.0", release)
    assert [(one["title"], one["change"]) for one in said["own"]] == [
        ("Ένα δικό μου κείμενο", None)
    ]
    refused("ERR_INVALID_BEGUN", lambda: overlay(bench).begin())


def test_edits_become_a_commit_of_their_own_only_when_the_person_says_so(bench: CoreBench) -> None:
    root, repo = bench.checkout.root, Repo(bench.checkout.root)
    old = repo.git.commit()
    repo.put(
        {
            share.CODE: share.REPAIRED,
            "docs/νέο.md": "νέο\n",
            "policy/ring0.toml": (root / "policy/ring0.toml").read_text("utf-8") + "# δικό μου\n",
            "README.md": None,
        }
    )
    before = repo.on_disk()
    said = refused("ERR_HUMAN_DRIFT_OPEN", lambda: overlay(bench).begin())
    assert share.CODE in said
    assert "README.md" in said

    # One version is chosen for the next commit and the disk has another: nobody knows which one.
    repo.git.ask("add", share.CODE)
    repo.put({share.CODE: share.REPAIRED + "// και κάτι ακόμη\n"})
    said = refused("ERR_HUMAN_DRIFT_HALVES", lambda: overlay(bench).begin(with_edits=True))
    assert share.CODE in said
    repo.put({share.CODE: share.REPAIRED})

    shown = overlay(bench).begin(with_edits=True)
    assert set(shown["edits"]) == {share.CODE, "docs/νέο.md", "policy/ring0.toml", "README.md"}
    assert shown["protected"] == ["policy/ring0.toml"], "an update would stop there"
    assert (repo.git.commit(), look(root).branch) == (old, "main")
    done = overlay(bench).begin(with_edits=True, onto=old)
    repo.is_whole(done["commit"], BRANCH, bench.desk.home / "state")
    assert repo.on_disk() == before
    [own] = history(root, old, done["commit"])
    assert own.title == "Manual changes"
    who = repo.git.line("log", "-1", "--format=%an %ae %cn %ce")
    assert who == "local overlay overlay@localhost local overlay overlay@localhost"


def test_it_does_not_begin_on_a_state_that_nobody_can_name(bench: CoreBench) -> None:
    root, repo = bench.checkout.root, Repo(bench.checkout.root)
    first = repo.git.commit()
    other = repo.beside({"x.txt": "1\n"})
    assert "x-1" in refused("ERR_NOT_FOUND_RELEASE", lambda: overlay(bench).begin(release="x-1"))
    refused("ERR_INVALID_RELEASE", lambda: overlay(bench).begin(release=other))
    refused("ERR_NOT_FOUND_RELEASE", lambda: overlay(bench).begin(release="--all"))
    refused("ERR_STALE_SHOWN", lambda: overlay(bench).begin(onto=other))

    # A merge with a conflict in it is not ended here, and it is not lost either.
    repo.commit({"a.md": "ένα\n"})
    repo.git.ask("switch", "-q", "-c", "side", first)
    repo.commit({"a.md": "δύο\n"})
    is_clean, _ = Git(root, **PERSON)._asked(("merge", "main"), b"")[:2]
    assert is_clean == 1
    refused("ERR_RECONCILE_BEGUN", lambda: overlay(bench).begin())
    assert (root / ".git/MERGE_HEAD").exists()
    repo.git.ask("merge", "--abort")

    with held(bench.desk.home, "update"):
        said = refused("ERR_BUSY", lambda: overlay(bench).begin())
        assert "overlay update" in said
        assert str(os.getpid()) in said
        assert said.startswith(overlay(bench).stands()["busy"])
    overlay(bench).begin()


def test_a_lost_name_is_found_again_and_a_foreign_branch_is_asked_about(bench: CoreBench) -> None:
    root, repo = bench.checkout.root, Repo(bench.checkout.root)
    base = begun(bench)
    repo.commit({"docs/δικό-μου.md": "κάτι\n"}, "Δικό μου")
    repo.git.ask("update-ref", "-d", BASE)
    said = overlay(bench).stands()
    assert said["base"] == base
    assert [(one["code"], one["about"]) for one in said["notes"]] == [("base_found", (base[:12],))]
    assert repo.git.commit(BASE) == base

    # Without the memo too, only the person knows where it comes from.
    repo.git.ask("update-ref", "-d", BASE)
    (bench.desk.home / "state" / MEMO).write_text("{", encoding="utf-8")
    assert overlay(bench).stands()["base"] is None
    assert "--release" in refused("ERR_INVALID_BRANCH", lambda: overlay(bench).begin())
    tip = repo.git.commit()
    overlay(bench).begin(release=base, onto=tip)
    assert (repo.git.commit(TIP), repo.git.commit(BASE)) == (tip, base)
    assert [one["title"] for one in overlay(bench).stands()["own"]] == ["Δικό μου"]
    assert look(root).branch == BRANCH


def test_nothing_comes_on_it_while_something_is_not_in_order(bench: CoreBench) -> None:
    desk, repo = bench.desk, Repo(bench.checkout.root)

    def take() -> object:
        return overlay(bench).take("cand-none")

    assert "overlay begin" in refused("ERR_NOT_FOUND_OVERLAY", take)
    begun(bench)
    refused("ERR_NOT_FOUND_CHANGE", take)
    refused("ERR_NOT_FOUND_IN_OVERLAY", lambda: overlay(bench).drop("cand-none"))
    repo.put({share.CODE: "// δουλεύω εδώ\n"})
    assert share.CODE in refused("ERR_HUMAN_DRIFT_OPEN", take)
    repo.git.ask("checkout", "--", share.CODE)

    # A run works with the program, and its files may not change below it.
    make_session(desk.system, "the-person")
    ends = utc_text(datetime.now(UTC) + timedelta(hours=1))
    most = Amount.of(0.0, 1000, 0.0)
    submit(desk.system, "the-person", "run-mine", "κάτι δικό μου", most, ["local"], ends)
    assert "run-mine" in refused("ERR_IN_USE", take)
    desk.owner.call("run.cancel", {"run_id": "run-mine", "reason": "τέλος"})
    refused("ERR_NOT_FOUND_CHANGE", take)

    repo.git.ask("switch", "-q", "main")
    assert "git switch overlay" in refused("ERR_INVALID_PLACE", take)
    repo.git.ask("switch", "-q", BRANCH)

    other = Repo.made(bench.folder / "other", {"a.txt": "1\n"})
    elsewhere = Overlay(other.root, desk.home, desk.system)
    assert "another folder" in refused("ERR_INVALID_CHECKOUT", elsewhere.begin)


def test_an_accepted_change_comes_on_it_and_goes_again(bench: CoreBench) -> None:
    """The whole way of one change: the word of the gate, the yes, the branch, and back."""
    bench.smaller_ones_fail()
    desk, root, repo = bench.desk, bench.checkout.root, Repo(bench.checkout.root)
    base = begun(bench)
    made: Proposal = proposed(bench)
    name = made.candidate_id
    tried(bench, made)
    judged(bench, made)
    road = Road(desk)
    road.decided(made, decides="owner_merge")
    write(desk.system, desk.home, name, checkout=root)
    road.way()
    [waits] = overlay(bench).stands()["waits"]
    assert (waits["change"], waits["status"]) == (name, "awaiting_approval")
    assert "evolve approve" in refused("ERR_APPROVAL_REQUIRED", lambda: overlay(bench).take(name))
    road.yes(made)

    shown = overlay(bench).take(name)
    assert shown["paths"] == [share.CODE, share.MORE]
    assert (root / share.CODE).read_text(encoding="utf-8") == share.FAULTY, "only shown"
    code, words = typed(bench, "overlay", "take", name)
    assert (code, "Μπαίνει στο overlay με ένα δικό της commit" in words) == (3, True), words
    assert repo.git.commit() == base
    code, words = typed(bench, "overlay", "take", name, "--yes")
    assert (code, f"Η αλλαγή {name} είναι στο overlay." in words) == (0, True), words
    status = desk.system.call("promotion.rollout", {"candidate_id": name})["status"]
    assert status == "promoted", "the kernel sees by the files that it is in use"
    repo.is_whole(repo.git.commit(), BRANCH, desk.home / "state")
    assert (root / share.CODE).read_text(encoding="utf-8") == share.REPAIRED
    assert (root / share.MORE).read_text(encoding="utf-8") == share.NEW_TEST
    about: Json = json.loads((desk.home / f"store/prs/{name}/bundle.json").read_text("utf-8"))
    message = repo.git.line("log", "-1", "--format=%B")
    assert repo.git.tree_of("HEAD") == about["candidate_tree"]
    assert repo.git.line("rev-parse", "HEAD^") == base
    for part in (about["frozen_sha256"], f"overlay drop {name}", f"Harness-Change: {name}"):
        assert part in message
    said = overlay(bench).stands()
    assert [(one["change"], one["is_out"]) for one in said["own"]] == [(name, False)]
    assert said["waits"] == []
    refused("ERR_INVALID_CHANGE", lambda: overlay(bench).take(name))

    # Something else came later. It stays, unless it is in the same lines.
    repo.commit({"docs/δικό-μου.md": "κάτι\n"}, "Δικό μου")
    mine = repo.git.commit()
    repo.commit({share.CODE: share.REPAIRED.replace("no number of tokens", "wrong")}, "Στις ίδιες")
    assert share.CODE in refused("ERR_RECONCILE_CONFLICT", lambda: overlay(bench).drop(name))
    # The files are the ones from before it, as after `overlay back`, and the record does not know.
    repo.git.ask("reset", "-q", "--hard", base)
    code, words = typed(bench, "overlay")
    assert (code, "έχει γράψει ότι είναι σε χρήση" in words, f"undo {name}" in words) == (
        0,
        True,
        True,
    )
    repo.git.ask("reset", "-q", "--hard", mine)

    shown = overlay(bench).drop(name)
    assert shown["paths"] == [share.CODE, share.MORE]
    code, words = typed(bench, "overlay", "drop", name, "--yes")
    assert (code, f"Η αλλαγή {name} δεν είναι πια στο overlay." in words) == (0, True), words
    assert "Το harness έγραψε ότι δεν τη θέλεις." in words
    status = desk.system.call("promotion.rollout", {"candidate_id": name})["status"]
    assert status == "rolled_back"
    repo.is_whole(repo.git.commit(), BRANCH, desk.home / "state")
    assert (root / share.CODE).read_text(encoding="utf-8") == share.FAULTY
    assert not (root / share.MORE).exists()
    assert (root / "docs/δικό-μου.md").exists()
    said = overlay(bench).stands()
    assert [one["is_out"] for one in said["own"]] == [False, False, True]
    assert said["waits"] == [], "nobody wants it any more"
    refused("ERR_NOT_FOUND_IN_OVERLAY", lambda: overlay(bench).drop(name))
