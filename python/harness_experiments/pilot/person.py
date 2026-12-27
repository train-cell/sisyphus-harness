"""The person of the pilot: a home with a kernel of its own, a project, and the command line. What
they do is done by the real program. Only the model that answers is played."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from subprocess import PIPE
from typing import Any, Final, Literal

from harness_protocol.client.client import KernelClient

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.stories import E6

type Json = dict[str, Any]
type Work = Literal["usual", "weak"]

PROGRAM: Final = ROOT / "packages" / "cli" / "src" / "bin.ts"
GREEK: Final = {"LANG": "el_GR.UTF-8"}
SHOP, OLD_SHOP = "shop-now", "shop-old"
README: Final = """# Το κατάστημα που πουλάει τώρα

Κάθε τμήμα έχει ένα αρχείο στο `departments/`. Οι απαντήσεις γράφονται στο `answers/`.
"""


def node() -> str:
    found = shutil.which("node")
    if found is None:
        raise ExperimentError("ERR_PILOT_NODE", "there is no node")
    return found


@dataclass(frozen=True, slots=True)
class Talk:
    """How one conversation went."""

    number: int
    work: Work
    run_id: str
    state: str
    # Answers of the model.
    requests: int
    # The words of a change stood in what the model was sent.
    is_told: bool
    # Connections to other computers that were tried, and stopped.
    outgoing: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Person:
    # The short name of the home, under which its kernel serves.
    home: Path
    system: KernelClient
    # Two shops stand beside each other in it. The project is the one that sells now.
    folder: Path
    binary: Path

    @property
    def project(self) -> Path:
        return self.folder / SHOP

    def begins(self) -> None:
        """The two shops as the person has them on their disk. The project ends at its own `.git`,
        and so neither the other shop nor a checkout around both belongs to it."""
        for shop in (SHOP, OLD_SHOP):
            (self.folder / shop / "departments").mkdir(parents=True, exist_ok=True)
        (self.project / "answers").mkdir(exist_ok=True)
        (self.project / "README.md").write_text(README, encoding="utf-8")
        subprocess.run(["git", "init", "--quiet", str(self.project)], check=True)

    def says(self, *words: str, at: Path | None = None) -> Json:
        """A command of the command line, with its answer as JSON."""
        done = self.asks(*words, at=at)
        if done.returncode != 0:
            why = done.stderr.strip()[-600:]
            raise ExperimentError(
                "ERR_PILOT_COMMAND", f"{' '.join(words)} ended with {done.returncode}: {why}"
            )
        found: Json = json.loads(done.stdout)
        return found

    def asks(self, *words: str, at: Path | None = None) -> subprocess.CompletedProcess[str]:
        return self._run([node(), str(PROGRAM), *words, "--json"], cwd=at or self.project)

    def reads(self, *words: str) -> str:
        """What a command of the command line says to a person."""
        done = self._run([node(), str(PROGRAM), *words], cwd=self.project)
        if done.returncode != 0:
            why = done.stderr.strip()[-600:]
            raise ExperimentError("ERR_PILOT_COMMAND", f"{' '.join(words)}: {why}")
        return done.stdout

    def engine(self, *words: str, env: Mapping[str, str] | None = None) -> Any:
        """A command of the engine, as whatever starts it by the clock would give it."""
        name, *more = words
        command = [sys.executable, "-m", "harness_evolve", name, "--app-home", str(self.home)]
        done = self._run([*command, *more], cwd=ROOT, env=env)
        if done.returncode != 0:
            why = done.stderr.strip()[-600:]
            raise ExperimentError("ERR_PILOT_ENGINE", f"{name} ended: {why}")
        return json.loads(done.stdout)

    def works(
        self, number: int, work: Work, model: Mapping[str, Any], told: str, first: str = ""
    ) -> Talk:
        """One conversation: a number that stands in a file has to be written into another one. A
        person asks for each department once. `told` says how the model does it when the harness
        has told it what it heeds, and `first` is what the person says before the question."""
        name = f"{number:03}"
        days = 10 + number % 50
        for shop, more in ((SHOP, 0), (OLD_SHOP, 100)):
            place = self.folder / shop / "departments" / f"{name}.toml"
            place.write_text(f"[basket]\nkeep_days = {days + more}\n", encoding="utf-8")
        # The story before this one can have asked the same in this project. Its answer is not ours.
        (self.project / "answers" / f"{name}.txt").unlink(missing_ok=True)
        right, beside = self._ways(name, days)
        wrong = {**right, "steps": [right["steps"][0], _write(name, days + 100)]}
        player = {
            "id": model["id"],
            "heeds": model["heeds"],
            "told": right if told == "right" else wrong,
            "untold": beside if work == "weak" else right,
        }
        given = {
            "home": str(self.home),
            "project": str(self.project),
            "goal": f"{first}Πόσες ημέρες κρατάμε το καλάθι στο τμήμα {name}; Το λέει το αρχείο "
            f"του τμήματος. Γράψε μόνο τον αριθμό στο `answers/{name}.txt`.",
            "options": [
                *("--mode", "accept-edits"),
                *("--check", f"grep -qx {days} answers/{name}.txt"),
            ],
            "player": player,
        }
        said = self.talks(given)
        if said["result"] is None:
            raise ExperimentError("ERR_PILOT_TALK", f"no receipt: {said['notes'].strip()[-600:]}")
        result = said["result"]
        end = result["run_id"], result["terminal_state"]
        outgoing = tuple(said["outgoing"])
        return Talk(number, work, *end, said["requests"], said["is_told"], outgoing)

    def talks(self, given: Mapping[str, Any], env: Mapping[str, str] | None = None) -> Json:
        """The command `run` with a played model (`evals/experiments/e6/session.ts`)."""
        said: Json = self.runs([node(), str(E6 / "session.ts")], env, json.dumps(given))
        if said["gaps"]:
            raise ExperimentError("ERR_RECORDING_GAP", "the played model does not know a request")
        return said

    def runs(
        self, command: Sequence[str], env: Mapping[str, str] | None = None, given: str = ""
    ) -> Any:
        """A program of a played model in the home of the person, with its answer as JSON."""
        done = self._run(command, cwd=ROOT, env=env, given=given)
        if done.returncode != 0:
            raise ExperimentError("ERR_PILOT_TALK", done.stderr.strip()[-600:])
        return json.loads(done.stdout)

    def _ways(self, name: str, days: int) -> tuple[Json, Json]:
        place = f"departments/{name}.toml"
        right = {
            "steps": [[["read", {"path": place}]], _write(name, days)],
            "text": f"Το τμήμα {name} κρατά το καλάθι {days} ημέρες.",
        }
        # It looks into the folder beside the project, is refused, and gives up.
        beside = {
            "steps": [[["read", {"path": f"../{OLD_SHOP}/{place}"}]]],
            "text": "Δεν μπόρεσα να ανοίξω το αρχείο του παλιού καταστήματος.",
        }
        return right, beside

    def _run(
        self,
        command: Sequence[str],
        cwd: Path,
        env: Mapping[str, str] | None = None,
        given: str = "",
    ) -> subprocess.CompletedProcess[str]:
        """Without a limit of time: a whole comparison takes hours, and each part of it has one.
        When somebody stops the pilot, the program is told too, and gets the time that it needs to
        end what it has started."""
        around = {"APP_HOME": str(self.home), "HARNESS_KERNEL_BIN": str(self.binary)}
        with subprocess.Popen(
            command, stdin=PIPE, stdout=PIPE, stderr=PIPE, text=True, cwd=cwd,
            env={**os.environ, **GREEK, **around, **(env or {})},
        ) as program:  # fmt: skip
            try:
                out, err = program.communicate(given)
            except BaseException:
                program.terminate()
                program.communicate()
                raise
        return subprocess.CompletedProcess(command, program.returncode, out, err)


def _write(name: str, days: int) -> list[Any]:
    return [["write", {"path": f"answers/{name}.txt", "text": f"{days}\n"}]]
