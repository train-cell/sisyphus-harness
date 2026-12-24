"""A text of the model that holds a secret, or that names a path of the harness itself, is refused
as text that is not fit, and nothing is staged (plan H3, H10). The secret is built from parts here,
so that this file holds no whole secret. The answer is the one the growth reads in the real kernel,
and the kit's place for the plugin is the real one."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import NoGrowth
from harness_evolve.propose.writer import UNFIT
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    Moved,
    a_writer,
    folder_at,
    gap_named,
    grow,
    played_answer,
    played_files,
    two_gaps,
)
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.propose.propose_support import measured

# A token of the form that the secret scan refuses, built from parts.
TOKEN = "gh" + "p_" + "Q1x" * 8
# Paths of the harness that a plugin must not name: its rings, its policy, the kernel's state.
HARNESS_PATHS = (
    "../../policy/promotion.json",
    "crates/harness-guards/src/killswitch.rs",
    "config/killswitch.json",
)


def test_a_text_with_a_secret_or_a_path_of_the_harness_is_refused_and_nothing_is_staged(
    moved: Moved, tmp_path: Path
) -> None:
    # A refused attempt is an attempt: the part waits a day before the next one (plan §10.6).
    desk = moved.desk
    # Each refused text is one trial of the case, so the owner allows four for this case.
    desk.limits(max_per_cluster=4)
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    entry = played_files()["entry.mjs"]
    texts = {"a secret": f"{entry}\n// {TOKEN}\n"} | {
        f"a path {path}": f"{entry}\n// writes {path}\n" for path in HARNESS_PATHS
    }
    for number, (why, text) in enumerate(texts.items()):
        if number:
            moved.days(1)
        folder = folder_at(tmp_path, why.replace(" ", "-").replace("/", "-"))
        answer = played_answer({**played_files(), "entry.mjs": text})
        outcome = grow(desk, a_writer(folder, answer), gap_named(desk, CAPABILITY))
        assert isinstance(outcome, NoGrowth) and outcome.code == UNFIT, (why, outcome)
        assert (folder / "asked.json").exists(), why
    assert staged(desk) == []
