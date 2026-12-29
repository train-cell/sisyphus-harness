"""What becomes of the questions of a person when the program is upgraded and when it goes back
(plan section 16.6, card M8.1, row M8.1-R15).

The questions of the first test are real ones: the installed program works on a task, its model
wants a command that no rule allows, and the kernel writes the question. Rows written by a test are
only in the second one, in a temporary home (allowed by the owner on 2026-12-27): no program of
today writes the ledger of a build before the newest migration."""

from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from conftest_archive import build_archive, next_release, whole_release
from contents import ROOT, program_schema
from installed import Computer, Life, newest, old_ledger, running_kernel
from played import calls, played_model, project, says, set_up

NOW = program_schema(ROOT)


# --- questions that real runs have asked ----------------------------------------------------------


def rows(ledger: Path) -> dict[str, dict[str, Any]]:
    """Each question with all that the ledger holds of it, by the word that its command ends in."""
    db = sqlite3.connect(ledger.as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        asked = "SELECT * FROM pending_approvals JOIN sealed_approvals USING (approval_id)"
        return {row["summary"].split()[-1]: dict(row) for row in db.execute(asked)}
    finally:
        db.close()


def states(ledger: Path) -> dict[str, tuple[str, str | None]]:
    """The state of each question, and from where it was answered."""
    return {name: (row["status"], row["resolved_by_surface"]) for name, row in rows(ledger).items()}


def until(is_so: Callable[[], bool], seconds: float = 60) -> None:
    end = time.monotonic() + seconds
    while not is_so():
        assert time.monotonic() < end, "it did not happen in time"
        time.sleep(0.1)


class Person(Computer):
    """The installed program, and what a person does with the questions of its runs."""

    def does(self, *words: str) -> dict[str, Any]:
        done = self.run(*words, "--json", cwd=self.life.person / "έργο")
        assert done.returncode == 0, (words, done.stdout[-800:], done.stderr[-800:])
        return dict(json.loads(done.stdout.splitlines()[-1]))

    def asks(self, name: str, *more: str) -> str:
        """A run in the background whose model wants `make NAME`, up to the question for that."""
        run = str(self.does("run", "--detach", *more, f"Do the {name} job")["run_id"])
        until(lambda: name in rows(self.life.ledger))
        return run

    def answers(self, answer: str, name: str) -> None:
        sure = ("--yes",) if answer == "approve" else ()
        self.does(answer, *sure, rows(self.life.ledger)[name]["approval_id"])


def test_the_questions_of_real_runs_live_through_an_upgrade_and_end_with_the_way_back(
    release_folder: Path, tmp_path: Path
) -> None:
    life = Life.begin(tmp_path)
    dist = whole_release(release_folder)[1]
    assert life.install((dist["archive"], dist["sums"])).code == 0
    old = Person(life, life.place.resolve() / "versions" / "0.1.0")
    new = Person(life, life.place.resolve() / "versions" / "0.1.1")
    project(life.person / "έργο")
    # The key with which the kernel seals a question has to outlive the kernel. The one of a person
    # lies in the keychain, and this one in a file that is locked with a passphrase of the test.
    passphrase = life.app_home.parent / "passphrase"
    passphrase.write_text("only for this test, 24 letters", encoding="utf-8")
    passphrase.chmod(0o600)
    vault = ("--vault-passphrase-file", str(passphrase))

    names = ("open", "yes", "no", "late", "withdrawn", "open", "since", "again")
    turns = [calls("bash", {"command": f"make {name}"}, last_role="user") for name in names]
    turns += [says("done", last_role="tool") for _ in names]
    with played_model(tmp_path, turns) as address:
        set_up(life.app_home, address)
        with running_kernel(life, *vault):
            waiting = old.asks("open")
            old.asks("yes")
            old.answers("approve", "yes")
            until(lambda: rows(life.ledger)["yes"]["consumed_at_utc"] is not None)
            old.asks("no")
            old.answers("deny", "no")
            # One minute is the least, and nobody answers in it.
            old.asks("late", "--wait-minutes", "1")
            withdrawn = old.asks("withdrawn")
            old.does("cancel", withdrawn)
            until(lambda: states(life.ledger)["late"][0] == "expired", 120)
        before = rows(life.ledger)
        # The ledger knows four states. A question whose run was stopped has no state of its own:
        # its run is over, so a yes to it starts nothing, and it ends with its time.
        assert states(life.ledger) == {
            "open": ("pending", None),
            "yes": ("approved", "tui"),
            "no": ("denied", "tui"),
            "late": ("expired", None),
            "withdrawn": ("pending", None),
        }

        release = next_release(release_folder)
        upgraded = life.upgrade((release["archive"], release["sums"]))
        assert upgraded.code == 0, upgraded.err
        assert rows(life.ledger) == before, "each one as it was, in every column"
        with running_kernel(life, *vault):
            assert rows(life.ledger) == before, "also after the new kernel has looked at them"
            # The run was cut off with its kernel. The yes to its question counts when it goes on.
            new.answers("approve", "open")
            new.does("resume", waiting, "--wait-minutes", "1")
            assert rows(life.ledger)["open"]["consumed_at_utc"] is not None
            new.asks("since")
            new.answers("deny", "since")
            new.asks("again")
        since = states(life.ledger)
        assert since["open"] == ("approved", "tui") and since["since"] == ("denied", "tui")
        assert since["again"] == ("pending", None)

        asked = life.rollback()
        assert asked.code == 3 and states(life.ledger) == since
        lost = asked.err
        assert "You have answered 2 questions since then, and the answers would be lost:" in lost
        assert '  yes: Run in "έργο": shell: make open' in lost
        assert '  no: Run in "έργο": shell: make since' in lost
        assert "make again" not in lost and "All open approvals end" in lost

        done = life.rollback("--yes")
        assert done.code == 0, done.err
        # The file is the one of before. The kernel sees that it is not the one that it had last, so
        # a yes could work a second time, and it ends all that was open. That is its own rule.
        assert rows(life.ledger) == before
        with running_kernel(life, *vault):
            refused = old.run("approve", "--yes", before["open"]["approval_id"])
            assert refused.returncode != 0
        ended = dict.fromkeys(("open", "withdrawn"), ("expired", None))
        assert states(life.ledger) == {**{n: s for n, s in since.items() if n in before}, **ended}
        [kept] = life.copies("before-rollback")
        assert states(kept) == since, "and what was answered since is still in the copy"


# --- questions of a build before the newest migration ---------------------------------------------

# status, the surface of the answer, when the yes was used, what was asked
OLDER = {
    "waits": ("pending", None, None, "Run a command: make open"),
    "yes": ("approved", "tui", None, "Run a command: make yes"),
    "used": ("approved", "tui", "2026-12-01T00:05:00Z", "Run a command: make used"),
    "no": ("denied", "studio", None, "Run a command: make no"),
    "late": ("expired", None, None, "Run a command: make late"),
}


def write_question(
    db: sqlite3.Connection, name: str, row: tuple[str, str | None, str | None, str]
) -> None:
    """One row as `sealed_approvals::insert` writes it, with a seal that nobody can check: the key
    of a person never lies in a ledger."""
    status, surface, used, summary = row
    payload = json.dumps({"permission": "process_exec", "command": {"shell": name}})
    values = {
        "approval_id": f"approval-{name}",
        "session_id": "before",
        "kind": "tool_exec",
        "summary": summary,
        "payload_json": payload,
        "payload_sha256": "a" * 64,
        "principal": "owner",
        "target": name,
        "scopes_json": "[]",
        "policy_version": "1",
        "nonce": f"nonce-{name}",
        "receipt_mac": "b" * 64,
        "expires_at_utc": "2099-01-01T00:00:00Z",
        "status": status,
        "resolved_by_surface": surface,
        "consumed_at_utc": used,
        "created_at": "2026-12-01T00:00:00Z",
    }
    marks = ", ".join("?" for _ in values)
    db.execute(
        f"INSERT INTO pending_approvals ({', '.join(values)}) VALUES ({marks})",
        tuple(values.values()),
    )
    db.execute(
        "INSERT INTO sealed_approvals (approval_id, record_json, decision_revision)"
        " VALUES (?, ?, 0)",
        (values["approval_id"], payload),
    )


def older_rows(ledger: Path) -> dict[str, tuple[Any, ...]]:
    db = sqlite3.connect(ledger.as_uri() + "?mode=ro", uri=True)
    try:
        asked = (
            "SELECT p.target, p.status, p.resolved_by_surface, p.consumed_at_utc, p.summary,"
            " s.record_json FROM pending_approvals p JOIN sealed_approvals s USING (approval_id)"
        )
        return {row[0]: tuple(row[1:]) for row in db.execute(asked)}
    finally:
        db.close()


def test_a_migration_leaves_every_question_as_it_was(tmp_path: Path) -> None:
    life = Life.begin(tmp_path)
    old = build_archive(tmp_path / "old", "0.1.0", small=True, schema=NOW - 1)
    new = build_archive(tmp_path / "new", "0.1.1", small=True)
    assert life.install(old).code == 0
    old_ledger(life, NOW - 1, "before")
    with sqlite3.connect(life.ledger) as db:
        for name, row in OLDER.items():
            write_question(db, name, row)
    db.close()
    before = older_rows(life.ledger)
    assert {name: row[:4] for name, row in before.items()} == OLDER

    done = life.upgrade(new)
    assert done.code == 0, done.err
    assert newest(life.ledger) == NOW and older_rows(life.ledger) == before

    # Since the upgrade the person has said no to the question that waited, and yes to a new one
    # whose words, chosen by a model, would hide the rest of the line.
    with sqlite3.connect(life.ledger) as db:
        db.execute(
            "UPDATE pending_approvals SET status = 'denied', resolved_by_surface = 'tui'"
            " WHERE target = 'waits'"
        )
        write_question(db, "new", ("approved", "mobile", None, "Run:\r\x1b[2K make new"))
        # Nobody has answered this one: a model has reviewed it.
        write_question(db, "reviewed", ("approved", None, None, "Run a command: make reviewed"))
        write_question(db, "slow", ("expired", "tui", None, "Run a command: make slow"))
        for number in range(9):
            write_question(db, f"z{number}", ("denied", "tui", None, "Run a command: make z"))
    db.close()
    asked = life.rollback()
    assert asked.code == 3
    assert "You have answered 12 questions since then, and the answers would be lost:" in asked.err
    assert "  and 2 more" in asked.err
    assert "  yes, not used in its time: Run a command: make slow" in asked.err
    assert "  no: Run a command: make open" in asked.err
    assert "  yes: Run:  [2K make new" in asked.err and "\x1b" not in asked.err
    assert "make reviewed" not in asked.err and "All open approvals end (3 now)" in asked.err

    assert life.rollback("--yes").code == 0
    assert older_rows(life.ledger) == before
    [kept] = life.copies("before-rollback")
    assert set(older_rows(kept)) == {
        *OLDER,
        "new",
        "reviewed",
        "slow",
        *(f"z{n}" for n in range(9)),
    }
