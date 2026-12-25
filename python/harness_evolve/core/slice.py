"""Which code a change is about, who uses it, and which tests know it (plan §10.8 steps 2 and 3).

A change may touch the files that it was asked for, and new files beside them. Whoever wants more
asks for more: a patch that grows on the way is not the one that somebody has thought about.
"""

from __future__ import annotations

import json
import re
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE, PROGRAM, Entry
from harness_eval.core.room import Stand, is_proof
from harness_eval.core.tests import language_of
from harness_eval.core.wall import BUILT

from harness_evolve.errors import EvolveFailure

# So many files can one small change be about.
MOST_FILES: Final = 40
HOPS: Final = 2
MOST_TOLD: Final = 20
LIMIT_S: Final = 300.0
_OWNER: Final = re.compile(r"((?:packages|crates|apps|python)/([^/]+))/.+")
_CODE: Final = re.compile(r".+\.(?:py|ts|tsx|rs|css|json|toml)")
_ASK: Final = 'exec "$0" . < "$1"'


@dataclass(frozen=True, slots=True)
class Slice:
    # `packages/context`, and the name of the part in the store.
    owner: str
    artifact_id: str
    # The code that may change, as it stands in the base.
    files: tuple[str, ...]
    callers: tuple[str, ...]
    tests: tuple[str, ...]
    # The index does not know every caller of every language, and says so.
    is_complete: bool

    @property
    def folders(self) -> tuple[str, ...]:
        """Where a new file with code may stand."""
        return tuple(sorted({_folder(path) for path in self.files}))

    @property
    def proofs(self) -> str:
        """Where a new test stands."""
        if self.owner.startswith("python/"):
            return f"python/tests/{self.owner.removeprefix('python/')}"
        return f"{self.owner}/{'tests' if self.owner.startswith('crates/') else 'test'}"

    def may_touch(self, path: str, base: Mapping[str, Entry]) -> bool:
        """Code of the slice, or something new beside it."""
        if path in self.files:
            return True
        return path not in base and not is_proof(path) and _folder(path) in self.folders

    def may_prove(self, path: str, base: Collection[str]) -> bool:
        """A test that was there keeps its word, so only a new one can come."""
        return path not in base and is_proof(path) and path.startswith(f"{self.proofs}/")


def _folder(path: str) -> str:
    return path.rpartition("/")[0]


def files_for(starts: Iterable[str], base: Mapping[str, Entry]) -> tuple[str, tuple[str, ...]]:
    """The owner and the files of what was named: files, or folders with all that is in them."""
    found: set[str] = set()
    for start in starts:
        name = start.strip("/")
        here = [path for path in base if path == name or path.startswith(f"{name}/")]
        here = [path for path in here if _CODE.fullmatch(path) and not is_proof(path)]
        if not here:
            raise EvolveFailure("ERR_PART", f"there is no code of the program in {name}")
        found.update(here)
    owners = {told[1] for path in found if (told := _OWNER.fullmatch(path)) is not None}
    if len(owners) != 1 or not all(path.startswith(f"{min(owners)}/") for path in found):
        raise EvolveFailure("ERR_PART", "one change is about the code of one package")
    if len(found) > MOST_FILES:
        text = f"one change is about {MOST_FILES} files at most, and this would be {len(found)}"
        raise EvolveFailure("ERR_PART", text)
    if any(base[path].mode not in (FILE, PROGRAM) for path in found):
        raise EvolveFailure("ERR_PART", "a link is no code that somebody could change")
    return min(owners), tuple(sorted(found))


def part_name(owner: str) -> str:
    """One name for each package, so that two changes of it do not run beside each other."""
    kind, _, name = owner.partition("/")
    return f"core.{kind}.{re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')}"


def slice_of(stand: Stand, starts: Iterable[str]) -> Slice:
    """Asks the code index of this program about the base."""
    owner, files = files_for(starts, stand.files)
    question = stand.wall.folder / "question.json"
    question.write_text(json.dumps({"op": "impact", "paths": files, "hops": HOPS}) + "\n")
    program = stand.tree / BUILT / "debug/harness-code"
    said = stand.run(["/bin/sh", "-c", _ASK, str(program), str(question)], LIMIT_S)
    question.unlink()
    try:
        found: dict[str, Any] = json.loads(said.text.splitlines()[0])["ok"]
    except (IndexError, ValueError, KeyError, TypeError):
        raise CoreError("ERR_CODE_INDEX", f"no answer: {said.text.strip()[-300:]}") from None
    more = [{"path": path, "hop": HOPS + 1} for path in found.get("more_test_files", ())]
    callers = [path for path in _nearest(found["callers"]) if path not in files]
    tests = [path for path in _nearest([*found["tests"], *more]) if language_of(path) is not None]
    return Slice(
        owner=owner,
        artifact_id=part_name(owner),
        files=files,
        callers=tuple([path for path in callers if not is_proof(path)][:MOST_TOLD]),
        tests=tuple(tests[:MOST_TOLD]),
        is_complete=bool(found["is_complete"]),
    )


def _nearest(found: Iterable[Mapping[str, Any]]) -> list[str]:
    """Each file once: first those that use the code themselves, then those that use these. Only so
    many are told, and the far ones are the ones that somebody can do without."""
    ranked = sorted((not one.get("is_sure", True), one["hop"], one["path"]) for one in found)
    return list(dict.fromkeys(path for _, _, path in ranked))
