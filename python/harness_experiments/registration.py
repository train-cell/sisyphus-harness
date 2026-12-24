"""The registration of an experiment before its first attempt (plan §11.4 rule 1, H11).

What is registered covers everything that can change a result: the settings, the tasks and the
played model, the program of the arms, the harness itself with its kernel, its memory program and
its libraries, and the code that judges.
It is one JSON document with a digest for each part, so that a refusal can say which part changed.
The kernel keeps the digest of the document, and takes no second one for the same experiment.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.guard import code_digest
from harness_eval.arena.journal import JOURNAL, write_atomically
from harness_eval.arena.record import utc_now
from harness_protocol.canonical import canonical_json, canonical_sha256
from harness_protocol.client.client import KernelClient
from harness_protocol.client.errors import KernelError
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, kernel_binary, registry
from harness_experiments.settings import SETTINGS_FILE, Experiment, load_experiment

FORMAT = "registration/1"
FILE = "registered.json"
HOME = "registry"
CONFLICT = "ERR_COMMAND_CONFLICT"
# Longer texts do not fit into the record of the kernel. The document has them whole.
MOST_HYPOTHESIS, MOST_RULE = 1000, 512


@dataclass(frozen=True)
class Registration:
    """`digest` is the one that the kernel keeps."""

    document: Mapping[str, Any]
    registered_utc: str

    @property
    def digest(self) -> str:
        return canonical_sha256(dict(self.document))


def files_digest(files: Iterable[Path], root: Path) -> str:
    """Over names and bytes, sorted by name."""
    digest = hashlib.sha256()
    for path in sorted(files, key=lambda item: item.relative_to(root).as_posix()):
        name, content = path.relative_to(root).as_posix().encode(), path.read_bytes()
        digest.update(len(name).to_bytes(8, "big") + name)
        digest.update(len(content).to_bytes(8, "big") + content)
    return digest.hexdigest()


def _files(folder: Path) -> list[Path]:
    return [
        path
        for path in folder.rglob("*")
        if path.is_file() and not {"node_modules", "__pycache__"} & set(path.parts)
    ]


@dataclass(frozen=True)
class Part:
    """Files that can change a result. The names in the digest are relative to `root`."""

    name: str
    root: Path
    files: tuple[Path, ...]

    def digest(self) -> str:
        return files_digest(self.files, self.root)


def covered(experiment: Experiment) -> tuple[Part, ...]:
    """Everything that an attempt reads or runs, beside the settings and the judge."""
    folder, here = experiment.folder, experiment.folder.parent
    arms, python = ROOT / "evals" / "experiments", ROOT / "python"
    own = [path for path in _files(folder) if path != folder / SETTINGS_FILE]
    sources = [*ROOT.glob("packages/*/src"), *ROOT.glob("vendor/*/src"), ROOT / "defaults"]
    # The kernel starts the programs that lie beside it.
    beside = kernel_binary().parent
    programs = {path for path in beside.glob("harness-*") if path.is_file() and not path.suffix}
    return (
        Part("the tasks and the played answers", folder, tuple(own)),
        Part("the played models", here, (here / "models.json",)),
        Part("the program of the arms", arms, (*arms.glob("*.ts"), *_files(arms / "lib"))),
        Part("the harness", ROOT, tuple(path for source in sources for path in _files(source))),
        Part("the memory program", python, tuple(_files(python / "harness_memory"))),
        Part("the kernel", beside, tuple(programs)),
        Part("the libraries", ROOT, (ROOT / "pnpm-lock.yaml", ROOT / "uv.lock")),
        Part("the program of the experiments", ROOT, tuple(Path(__file__).parent.glob("*.py"))),
    )


def document_of(experiment: Experiment, protocol: Mapping[str, Any]) -> dict[str, Any]:
    """`protocol` is what this one run does with the settings: how often, and with which tasks."""
    return {
        "format": FORMAT,
        "settings": dict(experiment.values),
        "protocol": dict(protocol),
        "digests": {
            "the settings": experiment.digest(),
            "the judge": code_digest(),
            **{part.name: part.digest() for part in covered(experiment)},
        },
    }


def register(experiment: Experiment, protocol: Mapping[str, Any], out: Path, base: Path) -> str:
    """Register what will be run, or find that the same was registered here before. Returns the
    digest. Whatever changed since then is named, and nothing is run."""
    now = document_of(experiment, protocol)
    found = read(out)
    if found is None:
        if any(out.glob(f"*/{JOURNAL}")):
            # A registration of now would be later than they are, and says nothing about them.
            raise ExperimentError(
                "ERR_EXPERIMENT_CHANGED",
                f"{out} holds attempts without their registration: use a new folder",
            )
        found = Registration(now, utc_now())
        # First the file, so that a stop right after it can still be finished with the same time.
        write_atomically(
            out / FILE,
            canonical_json({"registered_utc": found.registered_utc, "document": now}),
        )
    else:
        _must_be(found, now, experiment.id)
    with registry(out / HOME, base) as kernel:
        _tell_kernel(kernel, experiment, found, out)
    return found.digest


def confirm(experiment: Experiment, protocol: Mapping[str, Any], out: Path) -> Registration:
    """The registration, after the last attempt. A change in the middle has touched attempts that
    were registered without it."""
    found = read(out)
    if found is None:
        raise ExperimentError("ERR_EXPERIMENT_CHANGED", f"{experiment.id}: {FILE} is gone")
    # The arms read the settings from the file, so the file counts and not what was read before.
    now = load_experiment(experiment.folder.parent, experiment.id)
    _must_be(found, document_of(now, protocol), experiment.id)
    return found


def _must_be(found: Registration, now: Mapping[str, Any], name: str) -> None:
    if found.document != now:
        raise ExperimentError(
            "ERR_EXPERIMENT_CHANGED",
            f"{name} was registered at {found.registered_utc}, and since then "
            f"{_differences(found.document, now)} changed. Results of both do not belong "
            "together: use a new folder",
        )


def read(out: Path) -> Registration | None:
    path = out / FILE
    if not path.exists():
        return None
    try:
        value = parse_strict(path.read_text(encoding="utf-8"), 64 << 20)
        if not isinstance(value, dict) or not isinstance(value["document"], dict):
            raise TypeError("no registration")
        return Registration(value["document"], str(value["registered_utc"]))
    except (KeyError, TypeError, UnicodeDecodeError, ContractError) as error:
        raise ExperimentError("ERR_EXPERIMENT_CHANGED", f"{FILE} cannot be read") from error


def _tell_kernel(
    kernel: KernelClient, experiment: Experiment, found: Registration, out: Path
) -> None:
    values = experiment.values
    try:
        kernel.call(
            "arena.register_experiment",
            {
                "command_id": f"register-{experiment.id}",
                "experiment_id": experiment.id,
                "hypothesis": values["hypothesis"][:MOST_HYPOTHESIS],
                "primary_outcome": experiment.measure.primary.value,
                "margin": experiment.measure.margin,
                "max_attempts": attempts_of(experiment, found.document["protocol"]),
                "stopping_rule": values["stop_rule"][:MOST_RULE],
                "scorer_sha256": found.digest,
                "registered_utc": found.registered_utc,
                "verdict": None,
            },
        )
    except KernelError as error:
        if error.code != CONFLICT:
            raise
        # The file says one thing and the kernel another, so somebody has changed the file.
        raise ExperimentError(
            "ERR_EXPERIMENT_CHANGED",
            f"{out.name}/{FILE} is not what the kernel has registered for {experiment.id}",
        ) from error


def attempts_of(experiment: Experiment, protocol: Mapping[str, Any]) -> int:
    """Attempts of both runs together, as they are planned."""
    earlier = int(protocol["earlier_repetitions"])
    main = int(protocol["repetitions"]) * len(experiment.arms)
    return len(protocol["tasks"]) * (earlier + main)


def _differences(old: Mapping[str, Any], new: Mapping[str, Any]) -> str:
    before, now = old.get("digests", {}), new["digests"]
    changed = [name for name in now if before.get(name) != now[name]]
    if "the settings" in changed:
        was, settings = old.get("settings", {}), new["settings"]
        fields = sorted(
            key for key in set(was) | set(settings) if was.get(key) != settings.get(key)
        )
        changed[changed.index("the settings")] = f"the settings ({', '.join(fields)})"
    if old.get("protocol") != new["protocol"]:
        changed.append("the number of tasks or repetitions")
    return " and ".join(changed) or "something"
