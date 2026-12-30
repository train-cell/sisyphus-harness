"""A real kernel for the tests of homeostasis. A plugin is installed the way the owner installs one
(a candidate is staged, then promoted by the store's own program while no kernel runs), and a run
is reported the way the runtime reports it (`ledger.record_telemetry`). Nothing here stands in for
our code. The kernel's clock is moved through the file that `HARNESS_CLOCK` names (debug builds)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from harness_evolve.clock import SimClock
from harness_evolve.propose.part import digest_of, files_of
from harness_protocol.client import KernelError
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import PATIENCE_S as STORE_PATIENCE_S
from tests.harness_memory.memory_support import Lab, a_lab
from tests.harness_protocol.client_support import REPO_ROOT, kernel_binary

Json = dict[str, Any]
TEMPLATES: Path = REPO_ROOT / "templates" / "organs"
RINGS = ("ring_2a", "ring_2b", "ring_1")
# The artifact kind that a template is stored as (plan H3; the kernel's own table is `organ_kind`).
KIND_OF_TEMPLATE = {
    "tokenizer_template": "tokenizer_profile",
    "toolpack_template": "mcp_policy",
    "automation_template": "cron_blueprint",
    "gateway_template": "gateway_filter",
    "memory_context_template": "context_policy",
    "skill_hook_template": "hook",
}
SKILL = {"SKILL.md": b"---\nname: greek\ndescription: Greek dates.\n---\nRead them slowly.\n"}
OWNER_WORDS = {"kind": "human", "reference": "the owner's words"}
SESSION = "ab" * 32


@dataclass
class Clock:
    """The kernel's clock: the real one, moved by the number of milliseconds in its file."""

    file: Path

    def move_to(self, moment: datetime) -> None:
        ms = int((moment - datetime.now(UTC)).total_seconds() * 1000)
        self.file.write_text(str(ms), encoding="utf-8")


@contextmanager
def a_kernel_on_a_clock(sealed: bool = False) -> Iterator[tuple[Lab, Clock]]:
    """A kernel whose clock the test moves. Ends with the kernel of the test."""
    file = Path(os.environ.get("TMPDIR", "/tmp")) / f"hk-clock-{os.getpid()}-{id(object())}.ms"
    file.write_text("0", encoding="utf-8")
    previous = os.environ.get("HARNESS_CLOCK")
    os.environ["HARNESS_CLOCK"] = str(file)
    try:
        for lab in a_lab(sealed):
            yield lab, Clock(file)
    finally:
        if previous is None:
            os.environ.pop("HARNESS_CLOCK", None)
        else:
            os.environ["HARNESS_CLOCK"] = previous
        file.unlink(missing_ok=True)


def install(lab: Lab, template: str, organ_id: str) -> str:
    """Stores a template as a live plugin of the owner. Returns the digest of the version."""
    folder = TEMPLATES / template
    files = {path.name: path.read_bytes() for path in sorted(folder.iterdir()) if path.is_file()}
    # The scripts of a template run, so they are stored executable.
    executable = frozenset(name for name in files if name.endswith(".mjs"))
    return install_files(lab, organ_id, KIND_OF_TEMPLATE[template], files, executable)


def install_files(
    lab: Lab,
    organ_id: str,
    kind: str,
    files: dict[str, bytes],
    executable: frozenset[str] = frozenset(),
    origin: Json = OWNER_WORDS,
) -> str:
    """Stores files as a live plugin of the owner, as the store takes them. The kernel computes the
    ring from the files: the lowest ring that it accepts is the one the manifest states."""
    name = f"install-{organ_id}"
    staged = lab.home / "candidates" / name
    shutil.rmtree(staged, ignore_errors=True)
    try:
        for path, content in files.items():
            target = staged / path
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            target.write_bytes(content)
            target.chmod(0o700 if path in executable else 0o600)
        digest = digest_of(files, executable)
        manifest: Json = {
            "artifact_id": organ_id,
            "kind": kind,
            "version": "1.0.0",
            "sha256": digest,
            "origin": origin,
            "files": files_of(files, executable),
        }
        for ring in RINGS:
            wish: Json = {
                "command_id": f"stage-{organ_id}-{ring}-{digest[:12]}",
                "candidate": name,
                "manifest": manifest | {"ring": ring},
            }
            try:
                lab.system.call("store.stage_candidate", wish)
                break
            except KernelError as problem:
                if problem.code != "ERR_RING_TOO_LOW" or ring == RINGS[-1]:
                    raise
    finally:
        shutil.rmtree(staged, ignore_errors=True)
    with lab.stopped():
        done = subprocess.run(
            [
                kernel_binary().with_name("store-probe"),
                str(lab.home / "store"),
                "promote",
                organ_id,
                digest,
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=STORE_PATIENCE_S,
        )
    assert done.returncode == 0, done.stderr
    return digest


def ran(
    lab: Lab,
    *offered: str,
    used: dict[str, int] | None = None,
    wrong: Sequence[str] = (),
    missed: Sequence[str] = (),
    origin: str = "user",
    kind: str = "task_done",
    wall_ms: int = 60_000,
    session: str = SESSION,
) -> str | None:
    """A run that has ended, as the observer tells it to the telemetry (D48): the plugins that it
    used, each with its tokens, and those that it had at hand and did not use."""
    parts = [{"part_id": part, "tokens": tokens} for part, tokens in (used or {}).items()]
    organs = {"used": parts, "offered": [*offered], "wrong": [*wrong], "missed": [*missed]}
    metadata: Json = {"organs": organs}
    told: Json = {
        "origin_id": origin,
        "session_hash": session,
        "project_id": "proj",
        "model_id": "small",
        "provider_id": "local",
        "kind": kind,
        "artifact_versions": {},
        "wall_ms": wall_ms,
        "metadata": metadata,
    }
    answer: str | None = lab.system.call("ledger.record_telemetry", told)
    return answer


def priced(home: Path, **prices: float | None) -> None:
    """The models of the person as `models add` writes them. `large=3` is the model `local/large`
    that costs three dollars for a million tokens that it reads."""
    folder = home / "config"
    folder.mkdir(exist_ok=True)
    models = []
    for name, dollars in prices.items():
        price = None if dollars is None else {
            "input_per_mtok": dollars,
            # Nobody may take one of these for the price of reading.
            "cached_input_per_mtok": 500, "output_per_mtok": 700, "as_of": "2026-12-01",
        }  # fmt: skip
        models.append({"id": name, "price": price})
    place: Json = {"id": "local", "dialect": "openai", "base_url": "http://127.0.0.1:1/v1"}
    file = folder / "models.json"
    file.write_text(json.dumps({"providers": [place | {"models": models}]}))
    # The kernel reads it too, and takes none that somebody else could have written.
    file.chmod(0o600)


@contextmanager
def a_run_at_work(lab: Lab, *parts: str, says: Any = None) -> Iterator[str]:
    """A run that has begun with these plugins, and that a person ends when the test has looked.
    `says` stands in the place of the list of its plugins."""
    work = Work(lab)
    run_id = work.begin("Δούλεψε με αυτά")
    with work.worker(run_id) as worker:
        named = says or [{"id": part, "sha256": "ab" * 32, "arm": "live"} for part in parts]
        setup: Json = {"phase": "setup", "model": "small", "parts": named}
        for state in ("queued", "running"):
            event: Json = {"run_id": run_id, "event_type": "status", "next_state": state}
            worker.call("run.append_event", event | {"payload": {"phase": "begin"}})
        worker.call(
            "run.append_event", {"run_id": run_id, "event_type": "status", "payload": setup}
        )
        yield run_id
    lab.owner.call("run.cancel", {"run_id": run_id, "reason": "user_cancelled"})


# stands in: the clock of the computer, because nobody waits ninety days. The kernel's own clock is
# the real one, and is moved to the same moment through its file (`HARNESS_CLOCK`).
class TimeLine:
    """A `SimClock` for the review, and the kernel's clock moved to the same moment. Both move
    together, forwards and backwards."""

    def __init__(self, kernel: Clock) -> None:
        self._kernel = kernel
        self.clock = SimClock(datetime.now(UTC))

    def now(self) -> datetime:
        return self.clock.now()

    def go_to(self, moment: datetime) -> None:
        self.clock.advance(moment - self.clock.now())
        self._kernel.move_to(self.clock.now())

    def days(self, count: float) -> None:
        self.go_to(self.clock.now() + timedelta(days=count))


def live_folder(lab: Lab, organ_id: str) -> Path:
    return lab.home / "store" / "artifacts" / organ_id / "live"
