"""The new tool pack: what a model writes of it, and what we write (plan §10.7, §12, H3).

The text of the model is data. It gives the pack its program, its tools and its own cases, and
nothing else. The manifest, the rights, the ring, the README and the test of it are written here
from the template, and so are the negative cases of ours (`battery`). What does not fit is refused
and never repaired.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final

from harness_eval.graders.last_line import alike
from harness_memory.distill.author import CommandAuthor, Written
from harness_memory.distill.clean import private_in, texts_in
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_evolve.errors import EvolveFailure
from harness_evolve.grow import battery
from harness_evolve.grow.words import PURPOSE, README, TEST, UNINSTALL
from harness_evolve.observe.record import Json
from harness_evolve.propose.operators import say
from harness_evolve.propose.part import files_of
from harness_evolve.propose.writer import UNFIT, Model
from harness_evolve.prove.ability import EXAMPLES

TEMPLATE: Final = Path(__file__).resolve().parents[3] / "templates" / "organs" / "toolpack_template"
ENTRY, TOOLS, CASES = "entry.mjs", "tools.json", "cases.json"
# What the model writes. Every other name is refused.
WRITTEN: Final = (ENTRY, TOOLS, CASES)
VERSION: Final = "1.0.0"
MOST_TOOLS: Final = 3
MOST_ARGUMENTS: Final = 4
MOST_DESCRIPTION: Final = 400
# The values of a list to choose from, and the letters of each.
MOST_VALUES: Final = 50
MOST_VALUE: Final = 100
# The critic reads both versions whole, and 60,000 letters at most (`policy/promotion.json`). With a
# longer pack nobody but the owner could look at it.
MOST_LETTERS: Final = 50_000
# The kit reads no more cases of one plugin.
MOST_CASES: Final = 100
MOST_LENGTH: Final = 10_000
MOST_ITEMS: Final = 1_000
MOST_NUMBER: Final = 10**12
# What a session pays at most for the texts of a plugin (`PROMPT_BUDGET_TOKENS` in the kit).
MOST_TOKENS: Final = 2_000
NO_TEXT: Final = "ERR_PLUGIN_TEXT"
_TOOL: Final = re.compile(r"[a-z][a-z0-9_]{1,31}")
_ARGUMENT: Final = re.compile(r"[a-z][a-z0-9_]{0,23}")
_CASE: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
_CODE: Final = re.compile(r"ERR_[A-Z0-9_]{1,40}")
# The end of its scheme is enough. With all of it a long text is looked through once for each sign.
_ADDRESS: Final = re.compile(r"[A-Za-z0-9+.-]://")
# A pack names no path above its own folder and no path of the harness: its rings, its policy, its
# configuration and its state, and the crates of the kernel.
_HARNESS_PATH: Final = re.compile(
    r"\.\./|(?:^|[\s'\"`(=/])(?:crates|policy|config|state|store)/|harness-(?:guards|kernel|store)"
)
# What a schema says of each type, and nothing more: each limit has a case that goes beyond it.
_SAYS: Final[Mapping[str, tuple[str, ...]]] = {
    "string": ("maxLength",),
    "array": ("items", "maxItems"),
    "integer": ("minimum", "maximum"),
    "number": ("minimum", "maximum"),
    "boolean": (),
}
# What the model has to know besides the wish. The kit and `pack_of` hold it to every line.
RULES: Final = (
    "Answer with one JSON object that has exactly these members, each a text: "
    + ", ".join(WRITTEN)
    + ".",
    "entry.mjs exports `async function run(input)`. input is {tool, args}. It returns the answer "
    "as a JSON object, or throws an Error whose member `code` is the code of the refusal.",
    "It is one file without imports, network, clock and chance: the same input always has the same "
    "answer. It reads and writes no file.",
    f"tools.json is a list of 1 to {MOST_TOOLS} tools, each with exactly name, description, "
    "input_schema and reads_only, which is true. A name has small Latin letters, digits and _. The "
    "description says in English and in Greek what the tool does and what it needs.",
    'input_schema is {"type": "object", "properties": …, "required": …, "additionalProperties": '
    f"false}} with at most {MOST_ARGUMENTS} properties. The type of a property is string with "
    f"maxLength (at most {MOST_LENGTH}) or enum (at most {MOST_VALUES} different values of at most "
    f"{MOST_VALUE} letters), integer or number with minimum and maximum, boolean, or array with "
    f"items of one of these types and maxItems (at most {MOST_ITEMS}). The limits of an integer "
    f"are whole numbers. A description of a property is one line of at most {MOST_DESCRIPTION} "
    "letters.",
    "The program refuses whatever does not fit the schema, with the codes in `codes`. A value that "
    "fits and cannot be used all the same has a code of your own that begins with ERR_.",
    'cases.json is {"negative": [{"case_id", "input", "refuse"}], "positive": [{"case_id", '
    '"input", "answer"}]}. An answer is what run returns, an object. A case_id has Latin letters, '
    "digits and _ . -.",
    f"At least {EXAMPLES} positive cases have different inputs, and every tool has two with "
    f"different answers. At least {battery.MIN_NEGATIVE} negative cases have different inputs that "
    f"do not say the code themselves, and they show at least {battery.MIN_KINDS} kinds of "
    "mistakes. Others are added to yours.",
    f"All of it together has at most {MOST_LETTERS} letters, with the added cases. No address, no "
    "secret, no name of a person and no path of a computer is in it.",
)


@dataclass(frozen=True, slots=True)
class ToolWish:
    """What the model is asked for. The words of the person are in `capability`, as data, and they
    go to the model and to no other place."""

    capability: str
    language: str
    cause: str
    kind: str
    files: tuple[str, ...] = WRITTEN
    rules: tuple[str, ...] = RULES

    def named(self) -> dict[str, Any]:
        return {**asdict(self), "codes": dict(battery.CODES)}


class ToolWriter:
    """A program that reads the wish as JSON and answers `{"text", "tokens", "cost_usd"}`, as the
    writers of M4.2 do. What it answers is data, and `pack_of` decides whether it is usable."""

    def __init__(
        self,
        command: list[str],
        model: Model,
        *,
        most_usd: float | None = None,
        seconds: float = 600.0,
    ) -> None:
        self._author = CommandAuthor(command, seconds=seconds)
        self.model = model
        # The most that one answer can cost. None: nobody knows.
        self.most_usd = most_usd

    def write(self, wish: ToolWish) -> Written:
        return self._author.ask(wish.named())


@dataclass(frozen=True, slots=True)
class Pack:
    """What the model has written, when all of it fits."""

    entry: str
    tools: tuple[Json, ...]
    negative: tuple[Json, ...]
    positive: tuple[Json, ...]
    # The negative cases that we have made from its tools.
    ours: tuple[Json, ...]

    @property
    def names(self) -> str:
        return ", ".join(str(one["name"]) for one in self.tools)


def organ_id_of(case_id: str) -> str:
    """The name of the pack: the same case always has the same one."""
    return f"toolpack-grow-{hashlib.sha256(case_id.encode()).hexdigest()[:10]}"


def pack_of(answer: str) -> Pack:
    """What the model wrote, or the reason why it is not usable."""
    told = _json(answer, "the answer of the model")
    if not isinstance(told, dict) or sorted(told) != sorted(WRITTEN):
        raise EvolveFailure(NO_TEXT, f"wanted exactly the files {', '.join(WRITTEN)}")
    if not all(isinstance(value, str) for value in told.values()):
        raise EvolveFailure(NO_TEXT, "each file must be text")
    if sum(map(len, told.values())) > MOST_LETTERS:
        raise EvolveFailure(UNFIT, f"its files have more than {MOST_LETTERS} letters")
    named, cases = _json(told[TOOLS], TOOLS), _json(told[CASES], CASES)
    # The files as they are written, and what they say when the escapes of JSON are read. Only the
    # second is what a person, a model and the program of the pack get.
    for text in (told, named, cases):
        _check_text(text)
    tools = _tools_in(named)
    if not isinstance(cases, dict) or set(cases) != {"negative", "positive"}:
        raise EvolveFailure(NO_TEXT, f"{CASES} has the lists negative and positive, and no more")
    negative = _cases_in(cases["negative"], "refuse")
    positive = _cases_in(cases["positive"], "answer")
    if len({one["case_id"] for one in (*negative, *positive)}) != len(negative) + len(positive):
        raise EvolveFailure(NO_TEXT, "two cases have the same case_id")
    _check_positive(positive, tools)
    _check_negative(negative, tools)
    theirs = battery.inputs_of(negative)
    # The same input twice is one case, and the kit counts it once.
    ours = [
        one for one in battery.ours_for(tools, positive) if not battery.inputs_of([one]) & theirs
    ]
    if len(negative) + len(positive) + len(ours) > MOST_CASES:
        raise EvolveFailure(UNFIT, f"with ours there are more than {MOST_CASES} cases")
    return Pack(told[ENTRY], tools, negative, positive, tuple(ours))


def files_for(pack: Pack, organ_id: str, language: str | None, tokens: int) -> dict[str, bytes]:
    """The whole pack as the store gets it. `tokens`: what its texts cost in a session."""
    template: Json = json.loads((TEMPLATE / "organ.json").read_text(encoding="utf-8"))
    says = str(pack.tools[0]["description"])
    manifest = template | {
        "organ_id": organ_id,
        "version": VERSION,
        "purpose": say(PURPOSE, language).format(names=pack.names, says=says)[:200],
        # The program runs in the sandbox. It needs nothing else, so it asks for nothing else.
        "permissions": [{"permission": "process_exec", "scopes": [ENTRY]}],
        "prompt_cost_tokens": tokens,
        "uninstall": [say(one, language) for one in UNINSTALL],
        "tests": [
            {
                "test_id": "text-1",
                "description": say(TEST, language),
                "command": ["organ-sdk", "text-test", "text-test.json"],
            }
        ],
    }
    cases = {"negative": [*pack.negative, *pack.ours], "positive": list(pack.positive)}
    texts = {ENTRY: pack.entry, CASES: _lines_of(cases), **texts_for(pack, language)}
    # Whoever looks at a pack in use reads its manifest by the contract, which wants every file.
    manifest["files"] = files_of({path: text.encode() for path, text in texts.items()})
    texts["organ.json"] = _shown(manifest) + "\n"
    if sum(map(len, texts.values())) > MOST_LETTERS:
        raise EvolveFailure(UNFIT, f"with our cases it has more than {MOST_LETTERS} letters")
    return {path: text.encode() for path, text in texts.items()}


def texts_for(pack: Pack, language: str | None) -> dict[str, str]:
    """The files that a session may read, so they have a price (`prompt_cost` in the kit)."""
    lines = "".join(f"- `{one['name']}`: {one['description']}\n" for one in pack.tools)
    names = [str(one["name"]) for one in pack.tools]
    test = {"files": ["README.md"], "must_contain": names, "must_not_contain": []}
    return {
        "README.md": say(README, language).format(names=pack.names, lines=lines),
        "text-test.json": _shown(test) + "\n",
        TOOLS: _shown(list(pack.tools)) + "\n",
    }


def priced_text(texts: Mapping[str, str]) -> str:
    """The text whose tokens the kit counts for the price, in the order in which it reads files."""
    return "\n".join(f"# {path}\n{texts[path]}" for path in sorted(texts))


def _shown(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2)


def _lines_of(cases: Mapping[str, Sequence[Json]]) -> str:
    """One case on each line, so that a person can read them and two versions can be compared."""
    lists = []
    for name, some in cases.items():
        lines = ",\n".join(f"    {json.dumps(one, ensure_ascii=False)}" for one in some)
        lists.append(f'  "{name}": [\n{lines}\n  ]')
    return "{\n" + ",\n".join(lists) + "\n}\n"


# ---------- what a text of the model may be ----------


def _check_text(told: Any) -> None:
    """Every text in a JSON value, the names of its members among them."""
    if found := private_in(told):
        raise EvolveFailure(UNFIT, f"the text of the model has {', '.join(found)} in it")
    for text in texts_in(told):
        if _ADDRESS.search(text):
            raise EvolveFailure(UNFIT, "the text of the model has an address in it")
        if _HARNESS_PATH.search(text):
            raise EvolveFailure(UNFIT, "the text of the model names a path of the harness")
        if not all(_is_ours(letter) for letter in text):
            raise EvolveFailure(UNFIT, "wanted text in Greek or Latin letters only")


def _is_ours(letter: str) -> bool:
    """Greek and Latin letters, and every sign that is no letter (as `writer._is_ours` does)."""
    return not letter.isalpha() or unicodedata.name(letter, "").startswith(("GREEK", "LATIN"))


def _json(text: str, what: str) -> Any:
    """Read as the kernel and the kit read it, so none of them finds something else in it."""
    try:
        return parse_strict(text)
    except ContractError as problem:
        raise EvolveFailure(NO_TEXT, f"{what} is no JSON: {problem.message}") from None


def _is_line(told: Any, most: int) -> bool:
    is_shown = isinstance(told, str) and told.isprintable() and bool(told.strip())
    return is_shown and len(told) <= most


def _are_different(told: Sequence[str]) -> bool:
    return len(set(told)) == len(told)


def _tools_in(told: Any) -> tuple[Json, ...]:
    if not isinstance(told, list) or not 1 <= len(told) <= MOST_TOOLS:
        raise EvolveFailure(NO_TEXT, f"{TOOLS} is a list of 1 to {MOST_TOOLS} tools")
    for one in told:
        _check_tool(one)
    if len({one["name"] for one in told}) != len(told):
        raise EvolveFailure(NO_TEXT, "two tools have the same name")
    return tuple(told)


def _check_tool(one: Any) -> None:
    wanted = {"name", "description", "input_schema", "reads_only"}
    if not isinstance(one, dict) or set(one) != wanted:
        raise EvolveFailure(NO_TEXT, f"each tool has exactly {', '.join(sorted(wanted))}")
    name, says, schema = one["name"], one["description"], one["input_schema"]
    if not isinstance(name, str) or _TOOL.fullmatch(name) is None:
        raise EvolveFailure(NO_TEXT, "a tool has a name that does not fit")
    if not _is_line(says, MOST_DESCRIPTION):
        raise EvolveFailure(
            NO_TEXT, f"{name} needs a description of one line, at most {MOST_DESCRIPTION} letters"
        )
    if one["reads_only"] is not True:
        raise EvolveFailure(UNFIT, f"{name} says that it changes something, and it has no right to")
    members = {"type", "properties", "required", "additionalProperties"}
    is_schema = isinstance(schema, dict) and set(schema) == members
    if not is_schema or schema["type"] != "object" or schema["additionalProperties"] is not False:
        raise EvolveFailure(NO_TEXT, f"the schema of {name} does not have the form that was asked")
    known, required = schema["properties"], schema["required"]
    if not isinstance(known, dict) or len(known) > MOST_ARGUMENTS:
        raise EvolveFailure(NO_TEXT, f"{name} has at most {MOST_ARGUMENTS} arguments")
    is_list = isinstance(required, list) and all(isinstance(one, str) for one in required)
    if not is_list or not set(required) <= set(known):
        raise EvolveFailure(NO_TEXT, f"{name} requires an argument that it does not have")
    if not _are_different(required):
        # A schema with that is wrong for some services, and with it every request of a session.
        raise EvolveFailure(NO_TEXT, f"{name} requires the same argument twice")
    for key, value in known.items():
        if _ARGUMENT.fullmatch(key) is None or not _is_limited(value, is_item=False):
            raise EvolveFailure(
                NO_TEXT, f"an argument of {name} has no type with its limits, or a text too long"
            )


def _is_limited(schema: Any, *, is_item: bool) -> bool:
    """Whether a schema has one type and every limit of it. A `description` may stand beside."""
    kind = schema.get("type") if isinstance(schema, dict) else None
    if not isinstance(kind, str) or kind not in _SAYS:
        return False
    says = {name: value for name, value in schema.items() if name not in ("type", "description")}
    if "description" in schema and not _is_line(schema["description"], MOST_DESCRIPTION):
        return False
    if kind == "string" and set(says) == {"enum"}:
        listed = says["enum"]
        is_short = isinstance(listed, list) and 1 <= len(listed) <= MOST_VALUES
        return is_short and all(_is_line(x, MOST_VALUE) for x in listed) and _are_different(listed)
    if set(says) != set(_SAYS[kind]):
        return False
    if kind == "string":
        return _is_count(says["maxLength"], MOST_LENGTH)
    if kind == "array":
        is_flat = not is_item and _is_limited(says["items"], is_item=True)
        return is_flat and _is_count(says["maxItems"], MOST_ITEMS)
    if kind == "boolean":
        return True
    low, high = says["minimum"], says["maximum"]
    types = (int,) if kind == "integer" else (int, float)
    are_numbers = all(type(one) in types and abs(one) <= MOST_NUMBER for one in (low, high))
    return are_numbers and low <= high


def _is_count(value: Any, most: int) -> bool:
    return type(value) is int and 1 <= value <= most


def _cases_in(told: Any, says: str) -> tuple[Json, ...]:
    if not isinstance(told, list):
        raise EvolveFailure(NO_TEXT, f"{CASES} has a list that is none")
    for one in told:
        if not isinstance(one, dict) or set(one) != {"case_id", "input", says}:
            raise EvolveFailure(NO_TEXT, f"a case has exactly case_id, input and {says}")
        name = one["case_id"]
        if not isinstance(name, str) or _CASE.fullmatch(name) is None:
            raise EvolveFailure(NO_TEXT, "a case has a case_id that does not fit")
        if name.startswith(battery.OURS):
            raise EvolveFailure(UNFIT, f"only our own cases begin with {battery.OURS}")
        if says == "refuse" and not (
            isinstance(one[says], str) and _CODE.fullmatch(one[says]) is not None
        ):
            raise EvolveFailure(NO_TEXT, f"the case {name} names no code")
    return tuple(told)


def _check_positive(positive: Sequence[Json], tools: Sequence[Json]) -> None:
    for one in positive:
        if battery.kind_of(one["input"], tools):
            raise EvolveFailure(UNFIT, f"the input of {one['case_id']} does not fit its schema")
        if not isinstance(one["answer"], dict) or not one["answer"]:
            raise EvolveFailure(UNFIT, f"the answer of {one['case_id']} is no object with members")
    if len(battery.inputs_of(positive)) < EXAMPLES:
        raise EvolveFailure(UNFIT, f"wanted are {EXAMPLES} positive cases with different inputs")
    for tool in tools:
        name = tool["name"]
        answers = [one["answer"] for one in positive if one["input"]["tool"] == name]
        # As the graders of the trial tell them apart.
        if all(alike(one, answers[0]) for one in answers):
            raise EvolveFailure(
                UNFIT, f"wanted are two positive cases of {name} with different answers"
            )


def _check_negative(negative: Sequence[Json], tools: Sequence[Json]) -> None:
    """Ten times the same mistake is one test, and the same input twice is one as well. An input
    that says its code is none, because a program can repeat it. The kit does not count it
    either."""
    tests = [one for one in negative if one["refuse"] not in json.dumps(one["input"])]
    if len(battery.inputs_of(tests)) < battery.MIN_NEGATIVE:
        raise EvolveFailure(
            UNFIT,
            f"wanted are {battery.MIN_NEGATIVE} negative cases with different inputs that do not "
            "say the code themselves",
        )
    kinds = battery.kinds_in(tests, tools)
    if len(kinds) < battery.MIN_KINDS:
        raise EvolveFailure(
            UNFIT,
            f"the negative cases show {len(kinds)} kinds of mistakes, and "
            f"{battery.MIN_KINDS} are wanted",
        )
