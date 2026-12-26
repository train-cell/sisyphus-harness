"""Finding past turns, and opening the exact one.

The kernel searches and decides what may be seen. This module asks it, makes the links, and says who
spoke: what a tool or a file wrote is never shown as the word of the person.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

from harness_memory.errors import MemoryFailure
from harness_memory.sessions.link import Link
from harness_memory.vault.index import Caller, Json

ROLES: Final = ("user", "assistant", "tool", "summary", "steer", "program")
# A person types these two: a request, and a correction while the work goes on. What the harness
# itself says to the model has the role `program`.
OF_THE_PERSON: Final = frozenset({"user", "steer"})
# In these conversations no person sits in front of the harness. What stands there as the turn of a
# user is the goal of a scheduled job.
WITHOUT_A_PERSON: Final = frozenset({"cron", "eval"})
RANGE_BYTES: Final = 1 << 20
# More of one entry than this is cut around the place, and the answer says so.
SHOWN_LETTERS: Final = 100_000


@dataclass(frozen=True, slots=True)
class Question:
    query: str
    # Only this conversation, or all of the project.
    session: str = ""
    # Who said it (`ROLES`). Empty for everybody.
    roles: tuple[str, ...] = ()
    branch: str = ""
    # From this moment on, and before that one. Each has its time zone.
    since: str = ""
    until: str = ""
    # How a run of the conversation ended: succeeded, failed, cancelled or budget_exhausted.
    outcome: str = ""
    limit: int = 10
    cursor: str = ""
    # Every conversation but this one.
    except_session: str = ""
    # Only what may go to a model on another computer. The kernel decides it.
    may_leave: bool = False


@dataclass(frozen=True, slots=True)
class Found:
    """One place that answers the question."""

    link: str
    project: str
    branch: str | None
    # Where the conversation was held: tui, studio, mobile, whatsapp, acp or cron.
    surface: str
    role: str
    by_person: bool
    when: str
    # The original words around the place.
    passage: str
    score: float
    reason: str
    # The same turn in forks of the conversation.
    also_in: list[str]


@dataclass(frozen=True, slots=True)
class Page:
    found: list[Found]
    cursor: str | None


@dataclass(frozen=True, slots=True)
class Turn:
    """What a link opens: one entry, and where in it the place is."""

    link: str
    project: str
    surface: str
    role: str
    by_person: bool
    when: str
    text: str
    # The place inside `text`.
    start: int
    end: int
    # True when the entry is longer than what is shown.
    is_cut: bool


class Sessions:
    """`system` asks for one project. `owner` speaks for the person, when one is there."""

    def __init__(self, system: Caller, owner: Caller | None = None) -> None:
        self._system = system
        self._owner = owner

    def search(self, project: str, question: Question) -> Page:
        """The places of one project. Nothing tells that another project has some as well."""
        return self._ask(self._system, {"project_id": project}, question)

    def search_everywhere(self, question: Question) -> Page:
        """The places of every project. Only a person who is there may ask for that."""
        if self._owner is None:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "only a person looks into every project")
        return self._ask(self._owner, {"all_projects": True}, question)

    def open(self, project: str, link: str, *, may_leave: bool = False) -> Turn:
        """The entry of a link, whole. The link must fit the entry in every part. With `may_leave`
        an entry that stays on this computer is as unknown as one that never was."""
        wanted = Link.read(link)
        asked: Json = {"entry_id": wanted.entry, "project_id": project, "may_leave": may_leave}
        place: Json = self._system.call("ledger.get_entry", asked)
        if (place["session_id"], place["turn_index"]) != (wanted.session, wanted.turn):
            raise MemoryFailure("ERR_LINK", "the parts of this link do not belong together")
        text = self._text(place)
        if wanted.end > len(text):
            raise MemoryFailure("ERR_LINK", "the place of this link is not in the entry")
        spare = max(0, SHOWN_LETTERS - (wanted.end - wanted.start)) // 2
        first = max(0, wanted.start - spare)
        shown = text[first : max(first + SHOWN_LETTERS, wanted.end)]
        return Turn(
            link=str(wanted),
            project=place["project_id"],
            surface=place["surface"],
            role=place["role"],
            by_person=_is_of_the_person(place),
            when=place["created_at"],
            text=shown,
            start=wanted.start - first,
            end=wanted.end - first,
            is_cut=len(shown) < len(text),
        )

    def _ask(self, caller: Caller, scope: Json, question: Question) -> Page:
        params: Json = {**scope, "query": question.query, "limit": question.limit}
        for name, value in (
            ("session_id", question.session),
            ("except_session_id", question.except_session),
            ("may_leave", question.may_leave),
            ("roles", list(question.roles)),
            ("git_branch", question.branch),
            ("since", _utc("since", question.since)),
            ("until", _utc("until", question.until)),
            ("outcome", question.outcome),
            ("cursor", question.cursor),
        ):
            if value:
                params[name] = value
        page: Json = caller.call("ledger.session_search", params)
        return Page([_found(hit) for hit in page["items"]], page["next_cursor"])

    def _text(self, place: Json) -> str:
        """The words of an entry without the secrets that are stored now, as a search shows them.
        Each letter stays at its place, because a link counts the letters as they were written."""
        shown, has_secret = self._read(place, redacted=True)
        if not has_secret:
            return shown.decode()
        letters: list[str] = []
        at = 0
        for letter in self._read(place, redacted=False)[0].decode():
            end = at + len(letter.encode())
            letters.append(letter if shown[at:end] == letter.encode() else "*")
            at = end
        return "".join(letters)

    def _read(self, place: Json, *, redacted: bool) -> tuple[bytes, bool]:
        """The bytes of an entry, and whether a stored secret was taken out of them."""
        read = bytearray()
        has_secret = False
        while True:
            part = self._system.call(
                "store.get_blob",
                {
                    "sha256": place["content_sha256"],
                    "project_id": place["project_id"],
                    "offset": len(read),
                    "length": RANGE_BYTES,
                    "redacted": redacted,
                },
            )
            read += bytes.fromhex(part["data_hex"])
            has_secret = has_secret or part.get("redacted", False)
            if len(read) >= part["total"]:
                return bytes(read), has_secret


def _is_of_the_person(place: Json) -> bool:
    return place["role"] in OF_THE_PERSON and place["surface"] not in WITHOUT_A_PERSON


def _found(hit: Json) -> Found:
    turn = hit["turn_index"]
    return Found(
        link=str(Link(hit["session_id"], turn, hit["entry_id"], hit["start"], hit["end"])),
        project=hit["project_id"],
        branch=hit["git_branch"],
        surface=hit["surface"],
        role=hit["role"],
        by_person=_is_of_the_person(hit),
        when=hit["created_at"],
        passage=hit["passage"],
        score=hit["score"]["fused"],
        reason=hit["score"]["reason"],
        also_in=[
            str(Link(copy["session_id"], turn, copy["entry_id"], hit["start"], hit["end"]))
            for copy in hit["also_in"]
        ],
    )


def _utc(name: str, moment: str) -> str:
    """The moment as the ledger writes it. A time without a zone could mean two moments."""
    if not moment:
        return ""
    try:
        given = datetime.fromisoformat(moment)
        if given.tzinfo is None:
            raise MemoryFailure("ERR_TIME", f"{name} needs its time zone, such as +02:00 or Z")
        utc = given.astimezone(UTC).replace(tzinfo=None)
    except (ValueError, OverflowError):
        raise MemoryFailure("ERR_TIME", f"{name} is no moment, such as 2026-12-23T18:00Z") from None
    return utc.isoformat(timespec="milliseconds") + "Z"
