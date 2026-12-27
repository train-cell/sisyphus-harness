"""The ledgers that the kernels of older gates have written, upgraded by the program of today and
given back (plan section 16.6, Appendix A "Migration contract", card M8.1, row M8.1-R27).

`ledgers/README.md` says how each was made. The other tests of the upgrade take a ledger that is put
together from the files of the schema; these were written by the older programs themselves."""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from copies import changes, damage
from installed import Archive, Life, newest, put_ledger

NOW = program_schema(ROOT)
LEDGERS = Path(__file__).with_name("ledgers")
FACTS: dict[str, dict[str, Any]] = json.loads((LEDGERS / "ledgers.json").read_text("utf-8"))


@pytest.fixture(scope="module")
def today(tmp_path_factory: pytest.TempPathFactory) -> Archive:
    return build_archive(tmp_path_factory.mktemp("today"), "0.2.0", small=True)


def ledger_of(tag: str) -> bytes:
    data = gzip.decompress((LEDGERS / f"{tag}.sqlite.gz").read_bytes())
    assert hashlib.sha256(data).hexdigest() == FACTS[tag]["sha256"], "it was changed by hand"
    return data


def rows(ledger: Path, question: str) -> list[tuple[Any, ...]]:
    db = sqlite3.connect(ledger.as_uri() + "?mode=ro", uri=True)
    try:
        return db.execute(question).fetchall()
    finally:
        db.close()


def test_each_gate_that_an_upgrade_can_start_from_has_its_ledger() -> None:
    assert {"m2-build", "m3-build", "m4-build"} <= set(FACTS)
    assert {path.name for path in LEDGERS.glob("*.gz")} == {f"{tag}.sqlite.gz" for tag in FACTS}


@pytest.mark.parametrize("tag", sorted(FACTS))
def test_the_ledger_of_an_older_build_comes_over_whole_and_goes_back(
    tag: str, today: Archive, tmp_path: Path
) -> None:
    life = Life.begin(tmp_path)
    schema = FACTS[tag]["schema"]
    old = build_archive(tmp_path / "old", "0.1.0", small=True, schema=schema)
    assert life.install(old).code == 0
    put_ledger(life, ledger_of(tag))
    asked = "SELECT approval_id, status FROM pending_approvals ORDER BY created_at, approval_id"
    before = rows(life.ledger, asked)
    assert newest(life.ledger) == schema < NOW
    assert sorted(status for _id, status in before) == ["approved", "denied", "pending"]

    done = life.upgrade(today)
    assert done.code == 0, done.err
    assert newest(life.ledger) == NOW and damage(life.ledger) is None
    [backup] = life.copies("backup")
    # Every row of then is there, byte for byte in the columns that it had. What the start itself
    # writes is named: this ledger lies on another disk than the one it was made on, so the kernel
    # takes it for one that came back from a backup, and ends what was open (`approvals.mark`).
    assert [line for line in changes(backup, life.ledger) if not BY_THE_START.match(line)] == []
    assert [status for _id, status in rows(life.ledger, asked)] == [
        "expired" if status != "denied" else status for _id, status in before
    ]
    goals = "SELECT contract_json FROM runs ORDER BY run_id"
    assert rows(life.ledger, goals) == rows(backup, goals) and len(rows(backup, goals)) == 3

    back = life.rollback("--yes")
    assert back.code == 0, back.err
    assert newest(life.ledger) == schema and rows(life.ledger, asked) == before
    assert changes(backup, life.ledger) == []


# The end of what was open, its count, and tables that did not exist then.
BY_THE_START = re.compile(
    r"(?:pending_approvals: 2 rows of now \(new or changed\), 2 rows of then"
    r"|approval_mark: 1 row of now \(new or changed\), 1 row of then"
    r"|\w+: \d+ rows? in a table that the old version does not know)"
)
