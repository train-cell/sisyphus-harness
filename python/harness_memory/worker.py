"""The memory as a program: `python -m harness_memory --app-home <folder>`.

It reads one request on each line of its standard input and writes one answer on each line of its
standard output, in JSON. It is started when somebody needs the memory, stays for the next request,
and ends when its input closes or when nobody asked for a while. It reads the tokens of the app home
itself, so no secret is on its command line.

    {"id": "1", "op": "search", "project": "proj-a", "query": "θύρα του API"}
    {"id": "1", "ok": {"hits": [...], "mode": "keyword", ...}}
    {"id": "2", "error": {"code": "ERR_NOT_FOUND", "message": "there is no note note-x"}}

`--as-owner` starts one that also speaks for the person: only a program that a person sits in front
of does that. What a model asks for goes to one without it.
"""

from __future__ import annotations

import argparse
import inspect
import json
import os
import select
import sys
import traceback
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import asdict, fields
from pathlib import Path
from typing import Any, Final

from harness_protocol.client import KernelClient, KernelError
from harness_protocol.errors import ContractError
from harness_protocol.reader import JsonValue, parse_strict

from harness_memory.curator import desk
from harness_memory.errors import MemoryFailure
from harness_memory.search import Embedder, LocalEmbedder, Retriever, Vectors
from harness_memory.sessions import Question, Sessions
from harness_memory.vault import Claim, Index, Vault
from harness_memory.vault.forget import Forgetter
from harness_memory.vault.index import Json

LINE_LIMIT: Final = 1 << 20
IDLE_SECONDS: Final = 300.0
# What only a person decides or may look at. The kernel refuses these to a program as well, except
# for the files of `forget` and `adopt`.
OF_A_PERSON: Final = frozenset(
    {
        *("confirm", "reject", "forget", "adopt", "search_everywhere"),
        *("pin_skill", "archive_skill", "restore_skill"),
    }
)


def _is_words(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


# The types of the members, as they are written at the operations and in `Claim`.
_FITS: Final[dict[str, Callable[[Any], bool]]] = {
    "str": lambda value: isinstance(value, str),
    "int": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "bool": lambda value: isinstance(value, bool),
    "float | None": lambda value: value is None or _is_number(value),
    "list[str]": _is_words,
    "tuple[str, ...]": _is_words,
    "Json": lambda value: isinstance(value, dict),
    "Json | None": lambda value: value is None or isinstance(value, dict),
}


def _check(what: str, given: Json, kinds: dict[str, str], needed: set[str]) -> None:
    """Refuses a member that is missing, unknown or of another type."""
    for name in sorted(set(given) - set(kinds)):
        raise MemoryFailure("ERR_SCHEMA_UNKNOWN_FIELD", f"{what} has no member {name[:64]!r}")
    for name in sorted(needed - set(given)):
        raise MemoryFailure("ERR_SCHEMA_REQUIRED", f"{what} needs the member {name!r}")
    for name, value in given.items():
        if not _FITS[kinds[name]](value):
            raise MemoryFailure("ERR_SCHEMA_TYPE", f"{name!r} of {what} has another type")


def _claim(given: Json) -> Claim:
    kinds = {field.name: str(field.type) for field in fields(Claim)}
    _check("a claim", given, kinds, {"project", "layer", "title", "body"})
    members: Json = {k: tuple(v) if isinstance(v, list) else v for k, v in given.items()}
    return Claim(**members)


def _parsed(line: bytes) -> JsonValue:
    try:
        return parse_strict(line.decode())
    except UnicodeDecodeError:
        raise MemoryFailure("ERR_JSON_UNICODE", "the line is not UTF-8") from None
    except ContractError as problem:
        raise MemoryFailure(str(problem.code), problem.message) from None


class Memory:
    """Everything that the program offers, by name."""

    def __init__(
        self,
        app_home: Path,
        system: KernelClient,
        owner: KernelClient | None = None,
        embedder: Embedder | None = None,
        skills: Path = desk.DEFAULTS,
    ) -> None:
        self._has_person = owner is not None
        self._vault = Vault(app_home, Index(system, owner))
        self._vectors = Vectors(app_home)
        self._sessions = Sessions(system, owner)
        self._forgetter = Forgetter(self._vault, self._vectors.drop)
        self._retriever = Retriever(self._vault, self._vectors, embedder)
        operations: list[Callable[..., Any]] = [
            self.search, self.still_there, self.learn,
            self.remember, self.correct, self.name_of,
            self.waiting, self.inspect, self.inspect_at, self.problems, self.rebuild,
            self.confirm, self.reject, self.forget, self.adopt,
            self.search_sessions, self.search_everywhere, self.open_turn,
            *desk.Desk(app_home, skills, self._vault, system, owner).operations,
        ]  # fmt: skip
        self._operations = {operation.__name__: operation for operation in operations}
        self._forgetter.finish_open()

    def close(self) -> None:
        self._vectors.close()

    def answer(self, line: bytes) -> Json:
        """The answer to one line. Every failure is an answer too."""
        request_id: str | None = None
        try:
            request = _parsed(line)
            name = request.get("id") if isinstance(request, dict) else None
            if not isinstance(request, dict) or not isinstance(name, str):
                raise MemoryFailure("ERR_SCHEMA_TYPE", "a request is an object with an id, as text")
            request_id = name
            return {"id": request_id, "ok": self._run(request)}
        except (MemoryFailure, KernelError) as failure:
            code, message = failure.code, failure.message
        except Exception as failure:  # noqa: BLE001 - the one who asked gets it as an answer
            # The next request may be fine, so the program goes on. The place goes to the log of the
            # one who started it; the message may have words of a note, so it does not.
            place = traceback.extract_tb(failure.__traceback__)[-1]
            kind = type(failure).__name__
            print(f"{kind} at {Path(place.filename).name}:{place.lineno}", file=sys.stderr)
            code, message = "ERR_INTERNAL", f"the memory failed ({kind})"
        return {"id": request_id, "error": {"code": code, "message": message}}

    def _run(self, request: Json) -> Any:
        name = request.get("op")
        operation = self._operations.get(name) if isinstance(name, str) else None
        if operation is None or not isinstance(name, str):
            raise MemoryFailure("ERR_SCHEMA_ENUM", f"op is one of {', '.join(self._operations)}")
        if name in OF_A_PERSON and not self._has_person:
            raise MemoryFailure("ERR_APPROVAL_REQUIRED", "a person decides this, and none is here")
        given = {member: value for member, value in request.items() if member not in ("id", "op")}
        members = inspect.signature(operation).parameters.values()
        needed = {member.name for member in members if member.default is member.empty}
        _check(name, given, {member.name: member.annotation for member in members}, needed)
        return operation(**given)

    def search(self, project: str, query: str, mode: str = "auto", limit: int = 8) -> Json:
        answer = self._retriever.search(project, query, mode=mode, limit=limit)
        # A hit does not say who has written it, and a model has to know whether a person did.
        origins = self._vault.origins([hit["note_id"] for hit in answer.hits])
        return asdict(answer) | {"origins": origins}

    def still_there(self, project: str, notes: list[str]) -> list[str]:
        return self._retriever.still_there(project, notes)

    def learn(self, most: int = 64) -> Json:
        return {"left": self._retriever.learn(most=most)}

    def remember(self, claim: Json, session: str = "") -> Json:
        return asdict(self._vault.remember(_claim(claim), session=session))

    def correct(self, note: str, claim: Json, session: str = "") -> Json:
        return asdict(self._vault.correct(note, _claim(claim), session=session))

    def name_of(self, claim: Json, corrects: str = "") -> str:
        return self._vault.name_of(_claim(claim), corrects)

    def waiting(self, project: str) -> list[Json]:
        return [asdict(seen) for seen in self._vault.waiting(project)]

    def inspect(self, note: str) -> Json:
        return asdict(self._vault.inspect(note))

    def inspect_at(self, project: str, rel_path: str) -> Json:
        return asdict(self._vault.inspect_at(project, rel_path))

    def problems(self) -> list[Json]:
        return [asdict(problem) for problem in self._vault.problems()]

    def rebuild(self) -> list[Json]:
        self._vault.rebuild()
        return self.problems()

    def confirm(self, note: str, claim_sha256: str) -> Json:
        done = self._vault.confirm(note, claim_sha256)
        return asdict(done) | {"explanation": done.explanation()}

    def reject(self, note: str, claim_sha256: str, reason: str) -> Json:
        return self._vault.reject(note, claim_sha256, reason)

    def forget(self, note: str) -> Json:
        done = self._forgetter.forget(note)
        return asdict(done) | {"explanation": done.explanation()}

    def adopt(self, path: str, project: str) -> Json:
        return self._vault.adopt(path, project)

    def search_sessions(
        self,
        project: str,
        query: str,
        session: str = "",
        roles: tuple[str, ...] = (),
        branch: str = "",
        since: str = "",
        until: str = "",
        outcome: str = "",
        limit: int = 10,
        cursor: str = "",
        except_session: str = "",
        may_leave: bool = False,
    ) -> Json:
        asked = Question(
            query, session, tuple(roles), branch, since, until, outcome, limit, cursor,
            except_session, may_leave,
        )  # fmt: skip
        return asdict(self._sessions.search(project, asked))

    def search_everywhere(
        self,
        query: str,
        roles: tuple[str, ...] = (),
        since: str = "",
        until: str = "",
        outcome: str = "",
        limit: int = 10,
        cursor: str = "",
    ) -> Json:
        asked = Question(
            query, roles=tuple(roles), since=since, until=until, outcome=outcome, limit=limit,
            cursor=cursor,
        )  # fmt: skip
        return asdict(self._sessions.search_everywhere(asked))

    def open_turn(self, project: str, link: str, may_leave: bool = False) -> Json:
        return asdict(self._sessions.open(project, link, may_leave=may_leave))


def lines(source: int, idle_seconds: float) -> Iterator[bytes | None]:
    """The lines of a pipe, until it closes or nothing comes for a while. None is a line that is too
    long; nothing after it can be read."""
    kept = bytearray()
    while True:
        end = kept.find(b"\n")
        if end >= 0:
            line = bytes(kept[:end])
            del kept[: end + 1]
            yield line
            continue
        if len(kept) > LINE_LIMIT:
            yield None
            return
        if not select.select([source], [], [], idle_seconds)[0]:
            return
        more = os.read(source, 1 << 16)
        if not more:
            return  # A line without its end was not sent whole, so it is no request.
        kept += more


def serve(memory: Memory, source: int, target: int, idle_seconds: float) -> None:
    with os.fdopen(target, "wb", closefd=False) as out:
        for line in lines(source, idle_seconds):
            if line is None:
                error = {"code": "ERR_LINE_TOO_LARGE", "message": f"a line has {LINE_LIMIT} bytes"}
                answer: Json = {"id": None, "error": error}
            else:
                answer = memory.answer(line)
            out.write(json.dumps(answer, ensure_ascii=False).encode("utf-8", "replace") + b"\n")
            out.flush()


def main(arguments: list[str] | None = None) -> int:
    options = argparse.ArgumentParser(prog="harness_memory", description="The memory as a program.")
    options.add_argument("--app-home", type=Path, required=True)
    options.add_argument("--as-owner", action="store_true", help="a person sits in front of this")
    options.add_argument("--idle-seconds", type=float, default=IDLE_SECONDS)
    options.add_argument("--embedding-url", default="", help="turns the search by meaning on")
    options.add_argument("--embedding-model", default="")
    options.add_argument(
        "--skills", type=Path, default=desk.DEFAULTS, help="the skills that come with the harness"
    )
    given = options.parse_args(arguments)
    try:
        with ExitStack() as open_things:
            embedder = None
            if given.embedding_url or given.embedding_model:
                embedder = LocalEmbedder(given.embedding_url, given.embedding_model)
            system = open_things.enter_context(KernelClient.connect(given.app_home, "system"))
            owner = (
                open_things.enter_context(KernelClient.connect(given.app_home, "owner"))
                if given.as_owner
                else None
            )
            memory = Memory(given.app_home, system, owner, embedder, given.skills)
            open_things.callback(memory.close)
            serve(memory, sys.stdin.fileno(), sys.stdout.fileno(), given.idle_seconds)
    except (MemoryFailure, KernelError) as failure:
        print(f"harness_memory: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except BrokenPipeError:
        return 0  # The one who asked is gone, so nobody waits for the answer.
    return 0
