"""docs/NETWORK.md is written out of the table of the network and the words of the privacy page."""

from __future__ import annotations

from pathlib import Path

from doc_check.network import render, rows_of, words_of

ROOT = Path(__file__).resolve().parents[4]
WORDS = ROOT / "apps" / "web" / "src" / "studio" / "settings" / "words.ts"
PAGE = ROOT / "docs" / "NETWORK.md"
CACHE = ROOT / ".cache" / "check"

ROW_IDS = {
    "model_provider", "tool_servers", "tool_server_sign_in", "tool_programs", "radar_feeds",
    "plugin_address",
    "home_network", "studio_page", "local_api", "webhooks", "local_model_probe",
    "model_facts", "memory_embedding",
    "speech_server", "trace_export", "whatsapp", "browser", "web_pages", "other_computers",
    "sandbox_bridge", "test_tools",
}  # fmt: skip


def test_the_words_have_a_title_and_sends_for_every_row_and_an_off_where_it_can_be_off() -> None:
    words = words_of(WORDS.read_text(encoding="utf-8"))
    can_be_off = {row["id"]: row["canBeOff"] for row in rows_of(ROOT, CACHE)}

    assert set(words["rows"]) == ROW_IDS
    for row_id, row in words["rows"].items():
        assert row["title"], row_id
        assert row["sends"], row_id
        if can_be_off[row_id]:
            assert row["off"], row_id


def test_the_table_has_the_rows_of_the_words_and_no_others() -> None:
    rows = rows_of(ROOT, CACHE)

    assert {row["id"] for row in rows} == ROW_IDS


def test_the_page_says_what_the_table_and_the_words_say() -> None:
    rows = rows_of(ROOT, CACHE)
    words = words_of(WORDS.read_text(encoding="utf-8"))

    assert PAGE.read_text(encoding="utf-8") == render(rows, words)


def test_the_page_names_every_file_of_every_row() -> None:
    rows = rows_of(ROOT, CACHE)
    text = PAGE.read_text(encoding="utf-8")

    for row in rows:
        for path in row["files"]:
            assert path in text, path
            assert (ROOT / path).is_file(), path
