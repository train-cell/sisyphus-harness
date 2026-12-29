"""A skill that nobody has counted is not an unused one (§9.3): as long as the use of skills has not
been counted for all the days that the curator looks back, a look marks nothing and puts nothing
away. The clock of these tests is moved by the test, and the switches are those of the kernel."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from harness_memory.curator import Curator, Review, Sources, why_uncounted
from harness_memory.curator.desk import Desk
from harness_protocol.client import JsonObject
from tests.harness_evolve.observe.evolve_support import Task, Work, used
from tests.harness_memory.memory_support import Lab, a_lab
from tests.harness_memory.skill_support import made_skill, promoted

DAY = timedelta(days=1)
COUNTS, FITS = "evolve.observe", "skills.fitting"


@pytest.fixture
def lab() -> Iterator[Lab]:
    for made in a_lab(sealed=True):
        made.automatic()
        yield made


def _curator(lab: Lab, defaults: Path) -> Curator:
    return Curator(Sources(lab.home, defaults, lab.system), lab.system, lab.owner)


def _days(curator: Curator, *days: float) -> list[Review]:
    start = datetime.now(UTC)
    return [curator.look(start + day * DAY) for day in days]


def _moves(reviews: list[Review]) -> list[list[tuple[str, str]]]:
    return [[(step.skill, step.now) for step in review.steps] for review in reviews]


def _why(review: Review) -> str | None:
    return None if review.uncounted is None else review.uncounted.code


def test_nothing_is_marked_or_put_away_while_nobody_counts(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one", body="# Tides\n")
    live = promoted(lab, "skill.two", name="two", body="# Poems\n")
    seen = _days(_curator(lab, tmp_path), 0, 14, 30, 60, 400)
    assert _moves(seen) == [[], [], [], [], []]
    assert {_why(review) for review in seen} == {"off"}
    assert [review.proposals for review in seen] == [[], [], [], [], []]
    assert live.is_dir()
    assert {account.state for account in seen[-1].accounts} == {"active"}


def test_the_days_count_from_the_moment_at_which_the_counting_began(
    lab: Lab, tmp_path: Path
) -> None:
    made_skill(tmp_path, "one")
    curator = _curator(lab, tmp_path)
    work = Work(lab)
    work.switch(COUNTS)
    # Without this switch a task gets no skill by itself, so that none was used says nothing.
    assert [_why(review) for review in _days(curator, 0, 45)] == ["off", "off"]
    work.switch(FITS)
    seen = _days(curator, 0, 14, 29.9, 30.1)
    assert _moves(seen) == [[], [], [], [("skill.one", "stale")]]
    assert [_why(review) for review in seen] == ["lately", "lately", "lately", None]
    assert seen[-1].steps[0].is_unused


def test_counting_for_one_model_only_is_no_count_of_the_harness(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    work = Work(lab)
    work.switch(FITS)
    on: JsonObject = {"kind": "switch", "value": True}
    lab.owner.call(
        "flags.set",
        {
            "flag_id": COUNTS, "model_id": "local/one", "value": on, "proven_benefit": False,
            "default_value": {"kind": "switch", "value": False},
        },
    )  # fmt: skip
    [review] = _days(_curator(lab, tmp_path), 45)
    assert (_moves([review]), _why(review)) == ([[]], "off")


def test_a_program_that_asks_for_a_review_hears_why_nothing_is_unused(
    lab: Lab, tmp_path: Path
) -> None:
    review = Desk(lab.home, tmp_path, lab.vault, lab.system, lab.owner).review_skills()
    assert review["uncounted"]["code"] == "off"
    assert review["uncounted"]["switch"] == COUNTS


def test_a_marked_skill_goes_no_further_while_nobody_counts(lab: Lab, tmp_path: Path) -> None:
    made_skill(tmp_path, "one")
    curator = _curator(lab, tmp_path)
    work = Work(lab)
    work.switch(FITS)
    work.switch(COUNTS)
    assert _moves(_days(curator, 0, 31)) == [[], [("skill.one", "stale")]]
    work.switch(COUNTS, False)
    # It was marked while somebody counted, and stays so. It goes no further.
    [away] = _days(curator, 90)
    assert (_moves([away]), _why(away), away.accounts[0].state) == ([[]], "off", "stale")
    work.switch(COUNTS)
    assert _moves(_days(curator, 100)) == [[("skill.one", "archived")]]


def test_a_task_that_nobody_has_read_yet_may_have_used_any_of_them(
    lab: Lab, tmp_path: Path
) -> None:
    made_skill(tmp_path, "one")
    curator = _curator(lab, tmp_path)
    work = Work(lab)
    work.switch(FITS)
    work.switch(COUNTS)
    work.run("δουλειά", Task(used=used({"skill.one": 10})))
    seen = _days(curator, 0, 40)
    assert (_moves(seen), _why(seen[1])) == ([[], []], "behind")
    work.look()
    assert why_uncounted(lab.system, datetime.now(UTC) + 40 * DAY) is None


def test_what_a_person_does_goes_on_while_nobody_counts(lab: Lab, tmp_path: Path) -> None:
    """A pin and an archive of a person look at the skills too, when no review has seen them."""
    for name in ("one", "two", "three"):
        made_skill(tmp_path, name, body=f"# {name}\n")
    curator = _curator(lab, tmp_path)
    now = datetime.now(UTC)
    curator.look(now)
    made_skill(tmp_path, "four", body="# four\n")
    curator.pin("skill.four", True, now + 40 * DAY)
    states = {name: account["state"] for name, account in curator.accounts().items()}
    assert set(states.values()) == {"active"}
    made_skill(tmp_path, "five", body="# five\n")
    assert curator.archive("skill.five", now + 90 * DAY)["state"] == "archived"
    states = {name: account["state"] for name, account in curator.accounts().items()}
    assert [name for name, state in states.items() if state != "active"] == ["skill.five"]


def test_two_that_say_the_same_are_shown_without_numbers_that_nobody_has(
    lab: Lab, tmp_path: Path
) -> None:
    text = "# Release\nMake the package, sign it, upload it and write the notes of the release.\n"
    for name in ("one", "two"):
        made_skill(tmp_path, name, "Makes a release of the package.", body=text)
    [review] = _days(_curator(lab, tmp_path), 0)
    [twins] = review.proposals
    assert twins.kind == "merge"
    assert "used" not in twins.reason
