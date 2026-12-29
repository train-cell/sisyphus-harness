"""The switches of the lab against the ones of the program, and how they stand for a model (plan §4
rules 6 and 7, D43)."""

from __future__ import annotations

import json
import re
import shlex
import subprocess
from pathlib import Path

import pytest
from harness_evolve.economics.used import Used
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.bench import Spent
from harness_evolve.flaglab.catalogue import file_of, why_left_out
from harness_evolve.flaglab.report import Report
from harness_evolve.flaglab.search import HELPS, TWICE, Seen
from harness_evolve.propose.part import POLICY, built_in, of_model
from harness_evolve.propose.standing import (
    FILE,
    TRIED,
    Standing,
    measured_in,
    standing_of,
    switches_id,
)
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_memory.memory_support import PATIENCE_S

REPO = Path(__file__).resolve().parents[4]
MODEL = "ollama/γλώσσα small"
FILTERS, CACHE, CHECK = "context.output_filters", "context.read_cache", "runtime.input_check"
DEFERRAL, SHORTLIST = "tools.deferral", "tools.shortlist"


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
    for flag in (
        "backend.docker",
        "evolve.propose",
        "orchestration.external",
        "record.screen",
        "trust.auto_review",
    ):
        assert flag not in TRIED
        assert why_left_out(flag) is not None
    assert why_left_out("nobody.knows") is None


def test_the_guide_says_how_many_switches_there_are_and_what_they_cost_at_first() -> None:
    """A new switch makes the first comparison larger, and a person reads the size there."""
    guide = (REPO / "docs/guides/EVOLVE.md").read_text(encoding="utf-8")
    [switches, times] = re.findall(
        r"With (\d+) switches the first comparison alone is (\d+) times all tasks", guide
    )[0]
    assert (int(switches), int(times)) == (len(TRIED), TWICE + len(TRIED))


def test_what_was_learned_about_the_tokens_of_a_model_is_not_tried() -> None:
    """An attempt begins in an empty home, so nothing was learned there and no pair of attempts
    could show a use."""
    assert "tokenizer.calibrated" not in TRIED
    why = why_left_out("tokenizer.calibrated")
    assert why is not None
    english, greek = why
    assert "empty home" in english
    assert "άδειο φάκελο" in greek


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


def test_a_switch_is_not_tried_when_the_person_has_switched_off_what_it_needs() -> None:
    """It would be tried with the other one on, against the word of the person."""
    standing = standing_of([row(DEFERRAL, MODEL, False)], {}, MODEL)
    assert set(TRIED) - set(standing.free) == {DEFERRAL, SHORTLIST}
    standing = standing_of([row(DEFERRAL, MODEL, True)], {}, MODEL)
    assert set(TRIED) - set(standing.free) == {DEFERRAL}


@pytest.mark.parametrize("language", ["en", "el"])
def test_the_lines_to_set_it_by_hand_work_with_every_name_of_a_model(language: str) -> None:
    now, both = frozenset({CACHE}), frozenset({CACHE, FILTERS})
    report = Report(MODEL, Standing(MODEL, {}, now), (FILTERS,), spent=Spent(Used(1, 0.0), 1.0))
    report.found.last = Seen(both, now, HELPS, 15, 15, 0.5, 0.4, 0.6)
    [line] = [line for line in report.text(language).splitlines() if "flags set" in line]
    assert shlex.split(line) == ["flags", "set", FILTERS, "on", "--model", MODEL]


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
