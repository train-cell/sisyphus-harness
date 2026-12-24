"""The switches of the lab against the ones of the program, and how they stand for a model (plan §4
rules 6 and 7, D43)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.catalogue import file_of, why_left_out
from harness_evolve.propose.part import POLICY, built_in, of_model
from harness_evolve.propose.standing import FILE, TRIED, measured_in, standing_of, switches_id
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_memory.memory_support import PATIENCE_S

REPO = Path(__file__).resolve().parents[4]
MODEL = "ollama/γλώσσα small"
FILTERS, CACHE, CHECK = "context.output_filters", "context.read_cache", "runtime.input_check"


def of_the_program(script: str, *given: str) -> Json:
    """Node reads the TypeScript of the program itself, so no copy of it is compared here."""
    done = subprocess.run(
        ["node", "--input-type=module", "-e", script, *given],
        cwd=REPO, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    found: Json = json.loads(done.stdout)
    return found


PROGRAM = """
    import { KNOWN_FLAGS } from "./packages/cli/src/work/flags.ts";
    import { MEASURED_FLAGS } from "./packages/cli/src/parts/switches.ts";
    const known = Object.fromEntries(KNOWN_FLAGS.map((flag) => [flag.flag_id, flag.off.kind]));
    console.log(JSON.stringify({ known, measured: [...MEASURED_FLAGS] }));
"""
READS = """
    import { switchesId, switchesIn } from "./packages/cli/src/parts/switches.ts";
    const [model, text] = process.argv.slice(1);
    const found = switchesIn(new Map([["flags.json", Buffer.from(text)]]));
    const said = { id: switchesId(model), model: found.modelId, isOn: [...found.isOn] };
    console.log(JSON.stringify(said));
"""


def test_somebody_has_decided_about_every_flag_of_the_program() -> None:
    program = of_the_program(PROGRAM)
    assert set(TRIED) == set(program["measured"])
    open_ones = [flag for flag in program["known"] if flag not in TRIED and not why_left_out(flag)]
    assert open_ones == []
    assert {program["known"][flag] for flag in TRIED} == {"switch"}
    for flag in ("trust.auto_review", "record.screen", "evolve.propose", "orchestration.external"):
        assert flag not in TRIED
        assert why_left_out(flag) is not None
    assert why_left_out("nobody.knows") is None


def test_the_program_reads_what_the_lab_writes() -> None:
    written = file_of(MODEL, {FILTERS})
    read = of_the_program(READS, MODEL, written.decode())
    assert (read["id"], read["model"]) == (switches_id(MODEL), MODEL)
    assert dict(read["isOn"]) == {flag: flag == FILTERS for flag in TRIED}
    assert measured_in({FILE: written}, MODEL) == dict(read["isOn"])
    # Nothing of this kind comes with the program, so without a measurement there is no file.
    assert built_in(f"flags.for-{of_model(MODEL)}", POLICY).files == {}


def row(flag: str, model: str, value: object) -> Json:
    kind = "switch" if isinstance(value, bool) else "count"
    return {"flag_id": flag, "model_id": model, "value": {"kind": kind, "value": value}}


def test_the_word_of_the_person_for_the_model_is_above_the_measurement() -> None:
    files = {FILE: file_of(MODEL, {FILTERS, CACHE})}
    rows = [
        row(CACHE, MODEL, False),
        row(CHECK, "*", True),
        row(FILTERS, "*", False),
        row(CHECK, "another", True),
        row("trust.auto_review", MODEL, True),
    ]
    standing = standing_of(rows, files, MODEL)
    assert standing.own == {CACHE: False}
    # The measurement names every switch, so the row for every model decides about none of them.
    assert standing.now == {FILTERS}
    assert CACHE not in standing.free
    assert set(standing.free) == set(TRIED) - {CACHE}
    assert standing_of(rows, {}, MODEL).now == {CHECK}


@pytest.mark.parametrize(
    "text",
    [
        "{",
        "[]",
        '{"model_id":"other","switches":[]}',
        f'{{"model_id":"{MODEL}"}}',
        f'{{"model_id":"{MODEL}","switches":[{{"flag_id":"{FILTERS}","is_on":1}}]}}',
        f'{{"model_id":"{MODEL}","switches":["{FILTERS}"]}}',
    ],
)
def test_a_part_that_nobody_can_read_is_no_measurement(text: str) -> None:
    with pytest.raises(EvolveFailure) as failure:
        measured_in({FILE: text.encode()}, MODEL)
    assert failure.value.code == "ERR_PART"
