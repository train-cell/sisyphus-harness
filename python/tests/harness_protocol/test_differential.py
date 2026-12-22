"""Differential test: 1500+ seeded mutations of the examples go through all three command line
tools.

The Python check, the Rust binary and the TypeScript script must print the same result line for
every
input line, byte for byte. The seed is fixed so that a failure can be replayed.
"""

from __future__ import annotations

import copy
import json
import os
import random
import shutil
import subprocess
from pathlib import Path

import pytest
from harness_protocol.contract_check import run
from tests.harness_protocol.protocol_fixtures import REPO, example_value, load_example

SEED = 20260101
COUNT = 1600
GREEK_EMOJI = "αβγ🙂 ελληνικά"


def good_seeds(example_files: list[Path]) -> list[tuple[str, object]]:
    seeds: list[tuple[str, object]] = []
    for path in example_files:
        if path.parent.name != "good":
            continue
        data = load_example(path)
        seeds.append((str(data["type"]), example_value(data)))
    return seeds


def leaves(node: object, path: list[object] | None = None) -> list[list[object]]:
    """Every location in the value, as a list of keys and indexes from the root."""
    here = path or []
    found: list[list[object]] = [here]
    if isinstance(node, dict):
        for key in node:
            found.extend(leaves(node[key], [*here, key]))
    elif isinstance(node, list):
        for index, item in enumerate(node):
            found.extend(leaves(item, [*here, index]))
    return found


def locate(root: object, where: list[object]) -> object:
    node = root
    for step in where:
        node = node[step]  # type: ignore[index]
    return node


def replace_at(root: object, where: list[object], new: object) -> object:
    if not where:
        return new
    parent = locate(root, where[:-1])
    parent[where[-1]] = new  # type: ignore[index]
    return root


def mutate(rng: random.Random, name: str, value: object) -> dict[str, object]:
    """One mutated envelope. Some mutations go to the envelope itself."""
    kind = rng.randrange(13)
    if kind == 11:
        return {"type": name}
    if kind == 12:
        return {"type": "NoSuchType", "value": value}
    work = copy.deepcopy(value)
    places = leaves(work)
    where = rng.choice(places)
    target = locate(work, where) if where else work
    if kind == 0 and isinstance(target, dict) and target:
        del target[rng.choice(sorted(target))]
    elif kind == 1 and isinstance(target, dict):
        target["zz_extra"] = rng.choice([1, "x", None, [1]])
    elif kind == 2:
        work = replace_at(work, where, rng.choice([7, "7", None, True, [], {}, "", 0.5]))
    elif kind == 3 and isinstance(target, list) and len(target) > 1:
        i, j = sorted(rng.sample(range(len(target)), 2))
        target[i], target[j] = target[j], target[i]
    elif kind == 4:
        work = replace_at(work, where, [target])
    elif kind == 5 and isinstance(target, str):
        work = replace_at(work, where, GREEK_EMOJI + target)
    elif kind == 6 and isinstance(target, str):
        work = replace_at(work, where, target + "x" * rng.randrange(250, 400))
    elif kind == 7 and isinstance(target, int | float) and not isinstance(target, bool):
        work = replace_at(work, where, rng.choice([9007199254740993, 1e300, -1e21, 2**60, 1e-300]))
    elif kind == 8 and isinstance(target, int) and not isinstance(target, bool):
        work = replace_at(work, where, float(target))
    elif kind == 9 and isinstance(target, dict):
        target["BAD KEY/~"] = "v"
    elif kind == 10 and isinstance(target, dict):
        target["__proto__"] = 1
    return {"type": name, "value": work}


def mutated_lines(seeds: list[tuple[str, object]]) -> list[str]:
    rng = random.Random(SEED)
    lines: list[str] = []
    for index in range(COUNT):
        name, value = seeds[index % len(seeds)]
        envelope = mutate(rng, name, value)
        if rng.random() < 0.15 and "value" in envelope:
            envelope = {"type": envelope["type"], "text": json.dumps(envelope.pop("value"))}
        line = json.dumps(envelope, ensure_ascii=False)
        assert "\n" not in line
        lines.append(line)
    return lines


def rust_binary() -> Path:
    """Builds the binary first: cargo rebuilds it when the generated schema text changed."""
    target = Path(os.environ.get("CARGO_TARGET_DIR", REPO / "target"))
    cargo = shutil.which("cargo")
    if cargo is None:
        pytest.fail("cargo is not on PATH; the Rust command line tool cannot be built")
    subprocess.run(
        [
            cargo,
            "build",
            "-p",
            "harness-protocol",
            "--bin",
            "contract-check",
            "--locked",
            "--offline",
        ],
        cwd=REPO,
        check=True,
    )
    return target / "debug" / "contract-check"


def typescript_outputs(lines: list[str]) -> list[str]:
    node = shutil.which("node")
    if node is None:
        pytest.fail("node is not on PATH; the TypeScript command line tool cannot run")
    script = REPO / "packages" / "protocol" / "src" / "contract-check-cli.ts"
    done = subprocess.run(
        [node, str(script)],
        input="\n".join(lines) + "\n",
        capture_output=True,
        text=True,
        check=False,
        cwd=REPO,
    )
    assert done.returncode == 0, done.stderr
    return done.stdout.splitlines()


def test_three_languages_agree_on_mutations(example_files: list[Path]) -> None:
    seeds = good_seeds(example_files)
    assert seeds, "no good examples to mutate"
    lines = mutated_lines(seeds)
    assert len(lines) >= 1500
    python_out = run([line.encode("utf-8") for line in lines])
    rust = subprocess.run(
        [str(rust_binary())],
        input=("\n".join(lines) + "\n").encode("utf-8"),
        capture_output=True,
        check=False,
    )
    assert rust.returncode == 0, rust.stderr.decode("utf-8", "replace")
    rust_out = rust.stdout.decode("utf-8").splitlines()
    ts_out = typescript_outputs(lines)
    assert len(python_out) == len(rust_out) == len(ts_out) == len(lines)
    differences = [
        f"input {line}\n  python {p}\n  rust   {r}\n  ts     {t}"
        for line, p, r, t in zip(lines, python_out, rust_out, ts_out, strict=True)
        if not p == r == t
    ]
    assert not differences, "\n".join(differences[:5]) + f"\n{len(differences)} difference(s)"
