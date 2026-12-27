"""Makes one of the ledgers in this folder: the kernel of an older build writes it, nobody else.

    .venv/bin/python packaging/tests/ledgers/make.py KERNEL TAG

KERNEL is the program `harness-kernel` of the tag TAG, built from `git archive TAG` with
`cargo build --offline --locked -p harness-kernel`. It works in a new temporary home and ends before
its ledger is read. The words in the ledger are the ones below: no person, no computer, no path of
one. README.md says what to do with the result.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT / "python"))

from harness_protocol.client import KernelClient  # noqa: E402

COMMANDS = {"open": "make open", "yes": "make yes", "no": "make no"}


def contract(run_id: str, session_id: str) -> dict[str, Any]:
    check = {"check_id": "note", "kind": "command", "description": "Η σημείωση υπάρχει"}
    return {
        "run_id": run_id,
        "session_id": session_id,
        "project": {
            "project_id": "demo",
            # The kernel wants a folder that is there. This one is there on every Mac.
            "root": "/usr/share/dict",
            "display_name": "Δοκιμή",
        },
        "base_revision": None,
        "contract_revision": 1,
        "goal": f"Η δουλειά {run_id}: διόρθωσε τη σημείωση.",
        "acceptance_checks": [{**check, "target": "cat note.md", "required": True}],
        "mode": "ask",
        "editable_scope": ["."],
        "tool_classes": ["read", "write", "shell"],
        "privacy": {"local_only": True, "allowed_providers": []},
        "caps": {},
    }


def work(home: Path) -> None:
    """Three runs in three conversations. Each has asked for one command."""
    with (
        KernelClient.connect(home, "system") as system,
        KernelClient.connect(home, "owner") as owner,
    ):
        for name, shell in COMMANDS.items():
            words = {"surface": "tui", "mode": "ask", "model_profile": "example"}
            session = system.call("ledger.session_create", {**words, "project_id": "demo"})
            run_id = f"run-{name}"
            grant = system.call("run.submit", {"contract": contract(run_id, session["session_id"])})
            asked = system.call(
                "trust.approval_create",
                {
                    "run_id": run_id,
                    "lease_epoch": grant["run"]["lease_epoch"],
                    "request": {
                        "permission": "process_exec",
                        "tool_class": "shell",
                        "command": {"shell": shell},
                    },
                },
            )
            if name != "open":
                approval = asked["approval"]
                owner.call(
                    "trust.approval_resolve",
                    {
                        "approval_id": approval["approval_id"],
                        "decision": "approved" if name == "yes" else "denied",
                        "decided_by": {"kind": "owner", "id": "owner"},
                        "decided_by_surface": "tui",
                        "decision_revision": approval["decision_revision"],
                        "decided_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    },
                )


def main() -> None:
    kernel, tag = Path(sys.argv[1]).resolve(), sys.argv[2]
    commit = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", f"{tag}^{{commit}}"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    base = Path(tempfile.mkdtemp(prefix="ol"))
    home, passphrase = base / "home", base / "passphrase"
    try:
        passphrase.write_text("only for this ledger, 24 letters", encoding="utf-8")
        passphrase.chmod(0o600)
        store = ["--secret-store", "vault", "--vault-passphrase-file", str(passphrase)]
        with (base / "said.txt").open("w") as said:
            running = subprocess.Popen(
                [str(kernel), "--app-home", str(home), "--stop-when-stdin-closes", *store],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=said,
            )
            try:
                until = time.monotonic() + 60
                while not (home / "run" / "kernel.sock").exists() and time.monotonic() < until:
                    time.sleep(0.05)
                work(home)
            finally:
                running.communicate(timeout=60)
        ledger = home / "state" / "ledger.sqlite"
        with sqlite3.connect(ledger.as_uri() + "?mode=ro", uri=True) as db:
            schema = db.execute("SELECT max(version) FROM schema_migrations").fetchone()[0]
        db.close()
        data = ledger.read_bytes()
        (HERE / f"{tag}.sqlite.gz").write_bytes(gzip.compress(data, mtime=0))
        path = HERE / "ledgers.json"
        facts = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        facts[tag] = {
            "commit": commit,
            "schema": schema,
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        path.write_text(json.dumps(facts, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(f"{tag}: {len(data)} bytes, migration {schema}")
    finally:
        shutil.rmtree(base)


if __name__ == "__main__":
    main()
