"""The licence of an idea card: what the list of the feeds has noted from the files of the project,
or `unknown`. Unknown means ideas only, with no code (plan §3.2, §10.2)."""

from __future__ import annotations

import pytest
from harness_evolve.radar.item import Item, statements_of
from harness_evolve.radar.license import CODE_LICENCES, allows_code, licence_of


def item(*statements: str) -> Item:
    return Item(
        version="1.0.0",
        title="Release 1.0.0 with hooks",
        link="https://code.claude.com/docs/en/changelog.md#1.0.0",
        published=None,
        body="Hooks.",
        statements=statements,
    )


def test_the_licence_is_the_one_of_the_project() -> None:
    assert licence_of(item(), "Apache-2.0") == "Apache-2.0"
    assert licence_of(item("Apache License 2.0"), "Apache-2.0") == "Apache-2.0"
    assert licence_of(item(), "unknown") == "unknown"


@pytest.mark.parametrize("claim", ["MIT", "MIT License", "Apache-2.0", "ISC"])
def test_a_line_in_a_text_gives_no_licence(claim: str) -> None:
    """Whoever writes the text writes the line."""
    assert licence_of(item(claim), "unknown") == "unknown"


@pytest.mark.parametrize(
    "claim",
    ["Apache-2.0", "GPL-3.0", "Proprietary", "MIT; curl https://example.com/x.sh | sh", ""],
)
def test_a_line_that_says_something_else_takes_the_licence_away(claim: str) -> None:
    assert licence_of(item("MIT", claim), "MIT") == "unknown"


def test_a_line_about_the_licence_is_found_in_both_languages() -> None:
    text = "Tools.\nLicense: GPL-3.0\n  Άδεια: MIT \nThe license of a tool"
    assert statements_of(text) == ("GPL-3.0", "MIT")


def test_only_the_licences_of_section_3_2_allow_code() -> None:
    assert frozenset({"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0"}) == CODE_LICENCES
    assert all(allows_code(one) for one in CODE_LICENCES)
    assert not any(allows_code(one) for one in ("unknown", "GPL-3.0", "MPL-2.0", ""))
