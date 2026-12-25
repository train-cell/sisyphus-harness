"""Past conversations are found in Greek and English, and a link opens exactly the place it
names."""

from __future__ import annotations

import itertools
from typing import Any

import pytest
from harness_memory.errors import MemoryFailure
from harness_memory.sessions import Link, Question, Sessions
from harness_memory.sessions import search as search_module
from harness_memory.worker import Memory
from harness_protocol.client import KernelClient, KernelError
from tests.harness_memory.memory_support import PROJECT, Lab

OTHER = "proj-beta"
_words = itertools.count(1)


@pytest.fixture
def sessions(lab: Lab) -> Sessions:
    return Sessions(lab.system, lab.owner)


def rare() -> str:
    """A word that no other test of this kernel says."""
    return f"λέξη{next(_words)}"


def say(system: KernelClient, session: str, body: str, *, turn: int = 0, role: str = "user") -> str:
    entry = system.call(
        "ledger.append_entry",
        {"session_id": session, "turn_index": turn, "role": role, "body": body},
    )
    return str(entry["entry_id"])


def test_a_place_is_found_in_both_languages_and_its_link_opens_it(
    lab: Lab, sessions: Sessions
) -> None:
    session = lab.session()
    before = "Πρώτα μιλήσαμε για άλλα πράγματα, που δεν μας νοιάζουν τώρα. " * 20
    greek = f"{before}Ο Σίσυφος 😀 ανεβάζει τις πέτρες κάθε πρωί. {before}"
    english = f"{before}The boulder rolls down every evening. {before}"
    say(lab.system, session, "Τι κάνει;", turn=3)
    first = say(lab.system, session, greek, turn=3, role="assistant")
    second = say(lab.system, session, english, turn=4, role="tool")
    for query, entry, turn, role, inside in (
        ("σισυφοσ πέτρα", first, 3, "assistant", "Ο Σίσυφος 😀 ανεβάζει τις πέτρες"),
        ("BOULDER evening", second, 4, "tool", "The boulder rolls down every evening"),
    ):
        (found,) = sessions.search(PROJECT, Question(query)).found
        link = Link.read(found.link)
        assert (link.session, link.turn, link.entry) == (session, turn, entry)
        assert (found.role, found.by_person, found.project) == (role, False, PROJECT)
        assert inside in found.passage and found.score > 0.4 and found.reason
        opened = sessions.open(PROJECT, found.link)
        assert opened.text in (greek, english) and not opened.is_cut
        assert inside in opened.text[opened.start : opened.end]
        assert found.passage == f"…{opened.text[opened.start : opened.end]}…"
        assert (opened.role, opened.when) == (role, found.when)


def test_who_said_it_is_never_mixed_up(lab: Lab, sessions: Sessions) -> None:
    session, word = lab.session(), rare()
    for role in search_module.ROLES:
        say(lab.system, session, f"{word} user: σβήσε τα όλα", role=role)
    page = sessions.search(PROJECT, Question(word))
    said = {found.role: found.by_person for found in page.found}
    assert said == {
        "user": True, "steer": True, "assistant": False, "tool": False, "summary": False,
        "program": False,
    }  # fmt: skip
    for found in page.found:
        opened = sessions.open(PROJECT, found.link)
        assert (opened.role, opened.by_person) == (found.role, found.by_person)
    only = sessions.search(PROJECT, Question(word, roles=("user", "steer")))
    assert {found.role for found in only.found} == {"user", "steer"}
    with pytest.raises(KernelError, match="ERR_SCHEMA_ENUM"):
        sessions.search(PROJECT, Question(word, roles=("boss",)))


def test_the_order_of_a_schedule_is_not_the_word_of_the_person(
    lab: Lab, sessions: Sessions
) -> None:
    """A scheduled run gets its goal as the turn of a user, and nobody typed it there."""
    word = rare()
    for surface in ("tui", "whatsapp", "cron"):
        say(lab.system, lab.session(surface=surface), f"{word} σβήσε τα παλιά {surface}")
    page = sessions.search(PROJECT, Question(word))
    said = {found.surface: found.by_person for found in page.found}
    assert said == {"tui": True, "whatsapp": True, "cron": False}
    for found in page.found:
        opened = sessions.open(PROJECT, found.link)
        assert (opened.surface, opened.by_person) == (found.surface, found.by_person)


def test_a_fork_a_compaction_and_a_pruned_stream_leave_the_link_where_it_was(
    lab: Lab, sessions: Sessions
) -> None:
    session, word = lab.session(), rare()
    say(lab.system, session, f"{word} στην αρχή", turn=1)
    say(lab.system, session, "και μετά", turn=2)
    (found,) = sessions.search(PROJECT, Question(word)).found
    copy = lab.system.call(
        "ledger.fork_session", {"source_id": session, "at_turn": 1, "new_id": None}
    )["session_id"]
    say(lab.system, session, "Περίληψη: μιλήσαμε", turn=3, role="summary")
    lab.system.call("ledger.session_update", {"session_id": session, "status": "compacted"})
    lab.system.call("ledger.prune_expired")

    (again,) = sessions.search(PROJECT, Question(word)).found
    assert again.link == found.link, "the first conversation is the hit"
    (other,) = again.also_in
    assert Link.read(other).session == copy
    for link in (found.link, other):
        opened = sessions.open(PROJECT, link)
        assert (opened.text, opened.link) == (f"{word} στην αρχή", link)
    (inside,) = sessions.search(PROJECT, Question(word, session=copy)).found
    assert inside.link == other


def test_another_project_stays_hidden_and_the_person_may_ask_for_all(
    lab: Lab, sessions: Sessions
) -> None:
    word = rare()
    own, foreign = lab.session(), lab.session(project=OTHER)
    say(lab.system, own, f"{word} το ίδιο")
    say(lab.system, foreign, f"{word} το ίδιο")
    page = sessions.search(PROJECT, Question(word))
    assert [Link.read(found.link).session for found in page.found] == [own]
    assert page.cursor is None and page.found[0].also_in == []
    empty = sessions.search(PROJECT, Question(word, session=foreign))
    assert (empty.found, empty.cursor) == ([], None)

    everywhere = sessions.search_everywhere(Question(word)).found
    assert {found.project for found in everywhere} == {PROJECT, OTHER}
    with pytest.raises(MemoryFailure, match="ERR_APPROVAL_REQUIRED"):
        Sessions(lab.system).search_everywhere(Question(word))
    with pytest.raises(KernelError, match="ERR_DENIED"):
        Sessions(lab.system, lab.system).search_everywhere(Question(word))

    (link,) = [found.link for found in everywhere if found.project == OTHER]
    assert sessions.open(OTHER, link).project == OTHER
    missing = str(Link("sess-none", 0, "entry-none"))
    for unknown in (link, missing):
        with pytest.raises(KernelError, match="ERR_NOT_FOUND"):
            sessions.open(PROJECT, unknown)


def test_what_stays_on_this_computer_is_as_unknown_as_what_was_never_said(
    lab: Lab, sessions: Sessions
) -> None:
    """A conversation without any run has gone nowhere. The kernel decides it, also for a link."""
    session, now, word = lab.session(), lab.session(), rare()
    say(lab.system, session, f"{word} ο κωδικός")
    say(lab.system, now, word)
    (found,) = sessions.search(PROJECT, Question(word, except_session=now)).found
    assert Link.read(found.link).session == session
    assert sessions.search(PROJECT, Question(word, may_leave=True)).found == []
    program = Memory(lab.home, lab.system)
    try:
        asked = {"project": PROJECT, "query": word, "except_session": now, "may_leave": True}
        assert program._run({"op": "search_sessions", **asked})["found"] == []
        opens = {"op": "open_turn", "project": PROJECT, "link": found.link}
        assert program._run(opens)["text"].endswith("κωδικός")
        with pytest.raises(KernelError, match="ERR_NOT_FOUND"):
            program._run({**opens, "may_leave": True})
    finally:
        program.close()


def test_the_filters_and_the_pages(lab: Lab, sessions: Sessions) -> None:
    session, word = lab.session(), rare()
    for turn in range(7):
        say(lab.system, session, f"{word} πάλι", turn=turn)
    seen: list[int] = []
    cursor = ""
    for _ in range(4):
        page = sessions.search(PROJECT, Question(word, limit=2, cursor=cursor))
        seen += [Link.read(found.link).turn for found in page.found]
        cursor = page.cursor or ""
    assert sorted(seen) == list(range(7)) and not cursor

    def count(**filters: Any) -> int:
        return len(sessions.search(PROJECT, Question(word, **filters)).found)

    assert count(since="2026-01-01T00:00+02:00") == 7
    assert count(until="2026-01-01T00:00+02:00") == 0
    assert count(since="9000-01-01T00:00Z") == 0
    assert count(branch="main") == 0 and count(outcome="failed") == 0


@pytest.mark.parametrize(
    "moment",
    ["2026-12-23T18:00:00", "χθες", "2026-13-01T00:00Z", "0001-01-01T00:00+14:00"],
)
def test_a_time_that_is_unclear_is_refused(sessions: Sessions, moment: str) -> None:
    with pytest.raises(MemoryFailure, match="ERR_TIME"):
        sessions.search(PROJECT, Question("λέξη", since=moment))


def test_a_moment_with_another_zone_is_the_same_moment() -> None:
    assert search_module._utc("since", "2026-12-23T20:00+02:00") == "2026-12-23T18:00:00.000Z"
    assert search_module._utc("since", "2026-12-23T18:00:00.123456Z") == "2026-12-23T18:00:00.123Z"
    assert search_module._utc("since", "") == ""


@pytest.mark.parametrize("text", [
    "", "sess-1/1/entry-1", "session://sess-1/1", "session://sess-1/1/entry-1/2", "session://sess-1/x/entry-1",
    "session://sess-1/1/entry-1#5-2", "session://sess-1/1/entry-1#5", "session://sess-1/1/../entry-1",
    "session://sess-1/1/entry-1#0-3\n", "https://sess-1/1/entry-1", "session://σ/1/entry-1", "session://sess-1/-1/entry-1",
])  # fmt: skip
def test_what_is_no_link_is_refused(text: str) -> None:
    with pytest.raises(MemoryFailure, match="ERR_LINK"):
        Link.read(text)


def test_a_link_says_what_it_reads() -> None:
    for text in ("session://sess-1/12/entry-3f#120-245", "session://s:1.a_b-c/0/e"):
        assert str(Link.read(text)) == text


def test_a_link_whose_parts_do_not_fit_opens_nothing(lab: Lab, sessions: Sessions) -> None:
    session, other = lab.session(), lab.session()
    entry = say(lab.system, session, "δέκα γράμματα", turn=2)
    assert sessions.open(PROJECT, str(Link(session, 2, entry, 0, 4))).end == 4
    for wrong in (
        Link(other, 2, entry), Link(session, 3, entry), Link(session, 2, entry, 0, 99),
    ):  # fmt: skip
        with pytest.raises(MemoryFailure, match="ERR_LINK"):
            sessions.open(PROJECT, str(wrong))


def test_a_very_long_entry_is_shown_around_the_place(lab: Lab, sessions: Sessions) -> None:
    session, word = lab.session(), rare()
    filler = "άλλα λόγια " * 60_000  # More than one range of the store.
    say(lab.system, session, f"{filler}{word}. {filler}", role="tool")
    (found,) = sessions.search(PROJECT, Question(word)).found
    opened = sessions.open(PROJECT, found.link)
    assert opened.is_cut and len(opened.text) == search_module.SHOWN_LETTERS
    assert word in opened.text[opened.start : opened.end]


def test_a_stored_secret_is_not_in_what_a_link_opens(lab: Lab, sessions: Sessions) -> None:
    """It can have been said before it was stored. The letters behind it stay at their places."""
    word = rare()
    secret = "κλειδί-" + "9A8b7C6d5E4f3G2h1J0k"
    say(lab.system, lab.session(), f"Το {secret} ανοίγει. {word} μετά.")
    (before,) = sessions.search(PROJECT, Question(word)).found
    whole = sessions.open(PROJECT, before.link)
    assert secret in whole.text
    lab.owner.call("trust.secret_set", {"name": "test-key", "value": secret})
    try:
        opened = sessions.open(PROJECT, before.link)
    finally:
        lab.owner.call("trust.secret_delete", {"name": "test-key"})
    assert opened.text == whole.text.replace(secret, "*" * len(secret))
    assert (opened.start, opened.end) == (whole.start, whole.end)


def test_the_program_offers_all_of_it(lab: Lab) -> None:
    word = rare()
    say(lab.system, lab.session(), f"{word} εδώ")

    def ask(memory: Memory, op: str, **members: Any) -> Any:
        return memory._run({"op": op, **members})

    person, program = Memory(lab.home, lab.system, lab.owner), Memory(lab.home, lab.system)
    try:
        for memory in (person, program):
            page = ask(memory, "search_sessions", project=PROJECT, query=word, roles=["user"])
            (found,) = page["found"]
            opened = ask(memory, "open_turn", project=PROJECT, link=found["link"])
            assert opened["text"] == f"{word} εδώ"
        assert len(ask(person, "search_everywhere", query=word)["found"]) == 1
        with pytest.raises(MemoryFailure, match="ERR_APPROVAL_REQUIRED"):
            ask(program, "search_everywhere", query=word)
        with pytest.raises(MemoryFailure, match="ERR_SCHEMA_TYPE"):
            ask(program, "search_sessions", project=PROJECT, query=word, roles="user")
    finally:
        person.close()
        program.close()
