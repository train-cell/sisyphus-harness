"""When the harness grows (plan §10.7, H3, H10): the observer's cases decide, a wish is a trigger,
and a denied right is never a gap. The runs are real: a real kernel, read by the real observer."""

from __future__ import annotations

from datetime import timedelta

from harness_evolve.clock import SimClock
from harness_evolve.grow.trigger import Wish, open_ones, wish_of
from harness_evolve.observe.cases import GAP, REPEAT, Case, open_cases
from tests.harness_evolve.observe.evolve_support import Call, Task, Work


def gaps(work: Work, clock: SimClock | None = None) -> list[Case]:
    """What `grow` without words takes the first one of."""
    return open_ones(work.lab.system, clock or work.clock, GAP)


def test_two_independent_gaps_of_one_ability_open_a_trigger_and_one_does_not(work: Work) -> None:
    work.run("Στείλε ένα fax", Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other")]))
    work.look()
    assert gaps(work) == []
    # The runs that ended since the last look are read before, so nobody has to look first.
    work.run("Send a fax", Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other")]))
    [case] = gaps(work)
    assert (case.at, case.independent) == ("tool:send_fax", 2)


def test_the_gap_with_the_most_occasions_comes_first(work: Work) -> None:
    for tool, times in (("send_fax", 2), ("count_lines", 3), ("read_pdf", 2)):
        for number in range(times):
            goal = f"Δοκιμή {number} για {tool}"
            work.run(goal, Task([Call(tool, "ERR_TOOL_UNKNOWN", "other")]))
    assert [case.independent for case in gaps(work)] == [3, 2, 2]
    assert gaps(work)[0].at == "tool:count_lines"


def test_three_repeats_of_one_workflow_open_a_trigger_and_two_do_not(work: Work) -> None:
    steps = [Call("bash", None, "shell", f"step {number}") for number in range(3)]
    for number in range(2):
        work.run(f"Φτιάξε την έκδοση {number}", Task(steps))
    work.look()
    assert open_ones(work.lab.system, work.clock, REPEAT) == []
    work.run("Φτιάξε την έκδοση 3", Task(steps))
    [case] = open_ones(work.lab.system, work.clock, REPEAT)
    assert case.independent == 3
    # It is no missing tool.
    assert gaps(work) == []


def test_an_explicit_wish_is_a_trigger_in_greek_and_in_english() -> None:
    greek = wish_of("/grow να διαβάζω αρχεία PDF")
    english = wish_of("grow read PDF files")
    assert greek == Wish("να διαβάζω αρχεία PDF", "el")
    assert english == Wish("read PDF files", "en")
    assert wish_of("/grow") is None
    assert wish_of("grow the cat") == Wish("the cat", "en")
    assert wish_of("please grow read PDF") is None
    # Latin letters say nothing about the language of the person, so what is known of it counts.
    assert wish_of("grow PDF", "el") == Wish("PDF", "el")


def test_the_trigger_is_the_observers_own_case_for_the_same_ledger(work: Work) -> None:
    for goal in ("Στείλε ένα fax", "Send a fax"):
        work.run(goal, Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other")]))
    work.look()
    [case] = open_cases(work.lab.system, work.clock).cases
    assert gaps(work) == [case]


def test_a_denied_right_that_caused_the_failures_opens_no_growth(work: Work) -> None:
    for goal in ("Γράψε στο αρχείο", "Write the file", "Γράψε ξανά"):
        work.run(goal, Task([Call("write", "ERR_DENIED", "write")], "failed", "external_refused"))
    assert gaps(work) == []


def test_two_similar_gaps_in_one_run_count_once(work: Work) -> None:
    calls = [Call("send_fax", "ERR_TOOL_UNKNOWN", "other"), Call("send_fax", "ERR_TOOL_UNKNOWN")]
    work.run("Στείλε ένα fax δύο φορές", Task(calls))
    assert gaps(work) == []


def test_the_time_of_the_trigger_is_the_clock_that_is_passed_in(work: Work) -> None:
    for goal in ("Στείλε ένα fax", "Send a fax"):
        work.run(goal, Task([Call("send_fax", "ERR_TOOL_UNKNOWN", "other")]))
    assert len(gaps(work)) == 1
    # More than the 30 days that a case counts: the same runs are then too old for a trigger.
    later = SimClock(work.clock.now() + timedelta(days=31))
    assert gaps(work, later) == []
