"""Look first (plan §10.7, H3): what the program already has is found before anything grows. The
skills and plugins are read from a real kernel and its store; the words are the kernel's own."""

from __future__ import annotations

import pytest
from harness_evolve.grow.look import (
    GUIDES,
    Hit,
    Inventory,
    Looked,
    Named,
    guides_in,
    look_first,
)
from tests.harness_evolve.observe.evolve_support import Work

READ_PDF = Named("read_pdf", "Reads a PDF file and returns its text")
SEND_FAX = Named("send_fax", "Sends a fax to a number")


def test_a_tool_that_already_does_the_work_is_proposed_for_use_and_nothing_grows(
    work: Work,
) -> None:
    looked = look_first(
        work.lab.system,
        work.lab.home,
        "read PDF file text",
        Inventory(tools=(READ_PDF, SEND_FAX)),
    )
    assert looked.hit is not None
    assert (looked.hit.kind, looked.hit.name, looked.hit.action) == ("tool", "read_pdf", "use")


def test_a_switch_that_would_close_the_gap_is_named_with_its_command_until_it_is_on(
    work: Work,
) -> None:
    note = Inventory(flags=(Named("tools.note", "It keeps a note for the project"),))

    def looked() -> Hit:
        found = look_first(work.lab.system, work.lab.home, "keep a note", note).hit
        assert found is not None and (found.kind, found.name) == ("flag", "tools.note")
        return found

    assert (looked().action, looked().command) == ("switch_on", "flags set tools.note on")
    assert "switched off" in looked().reason
    work.switch("tools.note")
    # It is there already, so nothing new has to grow for it.
    assert (looked().action, looked().command) == ("use", "")
    assert "is switched on" in looked().reason


@pytest.mark.parametrize(
    "wish", ["counts", "a tool that counts", "count", "ένα εργαλείο που λέει counts"]
)
def test_one_word_in_a_description_is_no_hit_and_one_in_a_name_is(work: Work, wish: str) -> None:
    """`count` stands in the description of a switch that counts something else."""

    def hit(named: Named) -> Hit | None:
        inventory = Inventory(commands=(named,))
        return look_first(work.lab.system, work.lab.home, wish, inventory).hit

    assert hit(Named("homeostasis", "Counts for 30 days what each plugin costs")) is None
    if "λέει" not in wish:
        assert hit(Named("count", "Something")) is not None


def test_the_reasons_are_in_the_language_of_the_person(work: Work) -> None:
    inventory = Inventory(tools=(READ_PDF,), commands=(Named("pdf", "Reads a PDF"),))

    def looked(wish: str, language: str) -> Looked:
        return look_first(work.lab.system, work.lab.home, wish, inventory, language)

    found = looked("read PDF", "el")
    assert found.hit is not None and "κάθε εργασία έχει" in found.hit.reason
    [other] = found.near
    assert other.reason == "το απαντά ήδη κάτι άλλο του προγράμματος"
    assert "αλλά όχι σελίδες" in looked("PDF σελίδες", "el").near[0].reason
    assert "but not pages" in looked("PDF pages", "en").near[0].reason


def test_each_near_miss_says_why_it_is_not_a_hit(work: Work) -> None:
    looked = look_first(
        work.lab.system,
        work.lab.home,
        "read PDF pages",
        Inventory(tools=(READ_PDF, SEND_FAX)),
    )
    # `read_pdf` shares two words with the wish and misses one. `send_fax` shares none at all.
    assert looked.hit is None
    assert [near.name for near in looked.near] == ["read_pdf"]
    [near] = looked.near
    assert "pdf" in near.reason.lower() and "pages" in near.reason


def test_a_greek_wish_and_an_english_tool_are_one_search_and_share_their_words(work: Work) -> None:
    looked = look_first(
        work.lab.system,
        work.lab.home,
        "σελίδες PDF",
        Inventory(tools=(Named("pdf", "Reads PDF"),)),
    )
    # The word that both languages share is found in the English tool. The Greek one is not.
    assert looked.hit is None
    [near] = looked.near
    assert near.name == "pdf"
    assert "pdf" in near.reason.lower() and "σελίδες" in near.reason


def test_an_empty_inventory_finds_nothing_and_leaves_growth_to_the_next_step(work: Work) -> None:
    looked = look_first(work.lab.system, work.lab.home, "flurble quux", Inventory())
    assert looked.hit is None
    assert looked.near == ()


def test_a_guide_of_the_program_that_answers_the_wish_is_proposed_for_reading(work: Work) -> None:
    guides = Inventory(guides=guides_in(GUIDES))
    looked = look_first(work.lab.system, work.lab.home, "the arena", guides)
    assert looked.hit is not None
    assert (looked.hit.kind, looked.hit.action) == ("guide", "explain")
    assert looked.hit.name.endswith("ARENA.md")
