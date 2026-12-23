"""Usage normalizer (plan §11.3, H8): each provider dialect gives fresh and cached input apart.

Each fixture file holds raw provider JSON, the expected numbers and their hand calculation. A count
that the provider did not report stays None, never 0. Cached tokens are counted once, not twice
and not lost, wherever the convention is known.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.usage.dialects import DIALECTS, by_total
from harness_protocol import validate
from harness_protocol.decode import encode_named
from harness_protocol.run_generated import Usage

FIXTURES = Path(__file__).parent / "fixtures"
Raw = dict[str, Any]


def _fixture(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))  # type: ignore[no-any-return]


CASES = [
    pytest.param(path.name, case, id=f"{path.stem}:{case['name']}")
    for path in sorted(FIXTURES.glob("*.json"))
    for case in _fixture(path)["cases"]
]


def _without(raw: Raw, path: str) -> Raw:
    """A copy of the raw JSON with one field removed; the path is dotted for nested fields."""
    result = copy.deepcopy(raw)
    *parents, last = path.split(".")
    holder = result
    for name in parents:
        holder = holder[name]
    del holder[last]
    return result


def _counts(usage: Usage) -> dict[str, int | None]:
    return {
        "input_uncached_tokens": usage.input_uncached_tokens,
        "input_cached_tokens": usage.input_cached_tokens,
        "cache_write_tokens": usage.cache_write_tokens,
        "output_tokens": usage.output_tokens,
        "reasoning_tokens": usage.reasoning_tokens,
    }


@pytest.mark.parametrize(("fixture", "case"), CASES)
def test_every_fixture_case_gives_the_hand_calculated_numbers(
    fixture: str, case: dict[str, Any]
) -> None:
    header = _fixture(FIXTURES / fixture)["header"]

    usage = DIALECTS[header["dialect"]](case["raw"])

    expected = {key: None for key in _counts(usage)} | case["expected"]
    assert _counts(usage) == expected, case["hand_calculation"]


@pytest.mark.parametrize("fixture", sorted(path.name for path in FIXTURES.glob("*.json")))
def test_every_fixture_says_it_is_synthetic_and_links_its_sources(fixture: str) -> None:
    data = _fixture(FIXTURES / fixture)
    header = data["header"]

    assert header["synthetic"] is True
    assert header["sources"]
    assert all(source.startswith("https://") for source in header["sources"])
    assert header["dialect"] in DIALECTS
    assert data["cases"], "a fixture file must hold at least one case"


@pytest.mark.parametrize("fixture", sorted(path.name for path in FIXTURES.glob("*.json")))
def test_every_result_is_a_valid_usage_record(fixture: str) -> None:
    data = _fixture(FIXTURES / fixture)
    for case in data["cases"]:
        usage = DIALECTS[data["header"]["dialect"]](case["raw"])

        assert validate("Usage", encode_named("Usage", usage)) is None, case["name"]


def _total_input(dialect: str) -> Callable[[Raw], int]:
    totals: dict[str, Callable[[Raw], int]] = {
        "anthropic_messages": lambda raw: (
            raw["input_tokens"]
            + raw["cache_creation_input_tokens"]
            + raw["cache_read_input_tokens"]
        ),
        "gemini_generate": lambda raw: (
            raw["promptTokenCount"] + raw.get("toolUsePromptTokenCount", 0)
        ),
        "openai_chat": lambda raw: raw["prompt_tokens"],
        "openrouter_chat": lambda raw: raw["prompt_tokens"],
        "openai_responses": lambda raw: raw["input_tokens"],
        "local_openai_compatible": lambda raw: raw["prompt_tokens"],
        "ollama_native": lambda raw: raw["prompt_eval_count"],
    }
    return totals[dialect]


WHOLE_CASES = [
    pytest.param(path.name, case, id=f"{path.stem}:{case['name']}")
    for path in sorted(FIXTURES.glob("*.json"))
    for case in _fixture(path)["cases"]
    if case["expected"].get("input_uncached_tokens") is not None
    and case["expected"].get("input_cached_tokens") is not None
]


@pytest.mark.parametrize(("fixture", "case"), WHOLE_CASES)
def test_cached_tokens_are_counted_once_when_the_convention_is_known(
    fixture: str, case: dict[str, Any]
) -> None:
    dialect = _fixture(FIXTURES / fixture)["header"]["dialect"]
    usage = DIALECTS[dialect](case["raw"])

    whole = _total_input(dialect)(case["raw"])

    # Counted twice would exceed the whole; lost would fall short of it.
    assert usage.input_uncached_tokens is not None
    assert usage.input_cached_tokens is not None
    assert usage.input_uncached_tokens + usage.input_cached_tokens == whole


ANTHROPIC = {
    "input_tokens": 50,
    "cache_creation_input_tokens": 10,
    "cache_read_input_tokens": 400,
    "output_tokens": 30,
}
GEMINI = {
    "promptTokenCount": 1000,
    "candidatesTokenCount": 50,
    "thoughtsTokenCount": 20,
    "cachedContentTokenCount": 400,
    "totalTokenCount": 1070,
}
OPENAI_CHAT = {
    "prompt_tokens": 1000,
    "completion_tokens": 50,
    "prompt_tokens_details": {"cached_tokens": 400},
    "completion_tokens_details": {"reasoning_tokens": 20},
}
OPENAI_RESPONSES = {
    "input_tokens": 1000,
    "output_tokens": 50,
    "input_tokens_details": {"cached_tokens": 400},
    "output_tokens_details": {"reasoning_tokens": 20},
}
OLLAMA = {"prompt_eval_count": 1000, "prompt_eval_cached_count": 400, "eval_count": 50}
LOCAL = {
    "prompt_tokens": 1000,
    "completion_tokens": 50,
    "prompt_tokens_details": {"cached_tokens": 400},
}

# Each row removes one field and says what must then be unknown. Nothing removed may read as 0.
REMOVALS = [
    pytest.param(
        "anthropic_messages", ANTHROPIC, "input_tokens", (None, 400, 30, None), id="a-input"
    ),
    pytest.param(
        "anthropic_messages",
        ANTHROPIC,
        "cache_creation_input_tokens",
        (None, 400, 30, None),
        id="a-creation",
    ),
    pytest.param(
        "anthropic_messages",
        ANTHROPIC,
        "cache_read_input_tokens",
        (60, None, 30, None),
        id="a-read",
    ),
    pytest.param(
        "anthropic_messages", ANTHROPIC, "output_tokens", (60, 400, None, None), id="a-output"
    ),
    pytest.param("gemini_generate", GEMINI, "promptTokenCount", (None, 400, 70, 20), id="g-prompt"),
    pytest.param(
        "gemini_generate", GEMINI, "cachedContentTokenCount", (None, None, 70, 20), id="g-cached"
    ),
    pytest.param("gemini_generate", GEMINI, "totalTokenCount", (None, 400, 70, 20), id="g-total"),
    pytest.param(
        "local_openai_compatible",
        LOCAL,
        "prompt_tokens_details",
        (None, None, 50, None),
        id="l-details",
    ),
    pytest.param(
        "gemini_generate", GEMINI, "candidatesTokenCount", (None, 400, None, 20), id="g-candidates"
    ),
    pytest.param(
        "gemini_generate", GEMINI, "thoughtsTokenCount", (None, 400, None, None), id="g-thoughts"
    ),
    pytest.param("openai_chat", OPENAI_CHAT, "prompt_tokens", (None, 400, 50, 20), id="c-prompt"),
    pytest.param(
        "openai_chat", OPENAI_CHAT, "completion_tokens", (600, 400, None, 20), id="c-completion"
    ),
    pytest.param(
        "openai_chat", OPENAI_CHAT, "prompt_tokens_details", (None, None, 50, 20), id="c-details"
    ),
    pytest.param(
        "openai_chat",
        OPENAI_CHAT,
        "prompt_tokens_details.cached_tokens",
        (None, None, 50, 20),
        id="c-cached",
    ),
    pytest.param(
        "openai_chat",
        OPENAI_CHAT,
        "completion_tokens_details.reasoning_tokens",
        (600, 400, 50, None),
        id="c-reasoning",
    ),
    pytest.param(
        "openai_responses", OPENAI_RESPONSES, "input_tokens", (None, 400, 50, 20), id="r-input"
    ),
    pytest.param(
        "openai_responses", OPENAI_RESPONSES, "output_tokens", (600, 400, None, 20), id="r-output"
    ),
    pytest.param(
        "openai_responses",
        OPENAI_RESPONSES,
        "input_tokens_details.cached_tokens",
        (None, None, 50, 20),
        id="r-cached",
    ),
    pytest.param(
        "openai_responses",
        OPENAI_RESPONSES,
        "output_tokens_details.reasoning_tokens",
        (600, 400, 50, None),
        id="r-reasoning",
    ),
    pytest.param(
        "ollama_native", OLLAMA, "prompt_eval_count", (None, 400, 50, None), id="o-prompt"
    ),
    pytest.param(
        "ollama_native", OLLAMA, "prompt_eval_cached_count", (None, None, 50, None), id="o-cached"
    ),
    pytest.param("ollama_native", OLLAMA, "eval_count", (600, 400, None, None), id="o-eval"),
    pytest.param(
        "openrouter_chat", OPENAI_CHAT, "prompt_tokens", (None, 400, 50, 20), id="or-prompt"
    ),
    pytest.param(
        "openrouter_chat",
        OPENAI_CHAT,
        "prompt_tokens_details.cached_tokens",
        (None, None, 50, 20),
        id="or-cached",
    ),
    pytest.param(
        "local_openai_compatible",
        LOCAL,
        "completion_tokens",
        (600, 400, None, None),
        id="l-completion",
    ),
]


@pytest.mark.parametrize(("dialect", "base", "field", "expected"), REMOVALS)
def test_removing_one_field_makes_only_its_dependents_unknown(
    dialect: str, base: Raw, field: str, expected: tuple[int | None, ...]
) -> None:
    raw = _without(base, field)

    usage = DIALECTS[dialect](raw)

    got = (
        usage.input_uncached_tokens,
        usage.input_cached_tokens,
        usage.output_tokens,
        usage.reasoning_tokens,
    )
    assert got == expected


@pytest.mark.parametrize("dialect", sorted(DIALECTS))
def test_a_complete_base_record_has_no_unknown_counts_it_could_know(dialect: str) -> None:
    by_dialect: dict[str, dict[str, Any]] = {
        "anthropic_messages": ANTHROPIC,
        "gemini_generate": GEMINI,
        "openai_chat": OPENAI_CHAT,
        "openai_responses": OPENAI_RESPONSES,
        "ollama_native": OLLAMA,
        "openrouter_chat": OPENAI_CHAT,
        "local_openai_compatible": LOCAL,
    }
    complete = by_dialect[dialect]

    usage = DIALECTS[dialect](complete)

    assert usage.output_tokens is not None
    assert usage.input_cached_tokens is not None


@pytest.mark.parametrize("wrong", ["1000", -5, True, 1.5, None])
@pytest.mark.parametrize(
    ("dialect", "base", "field"),
    [
        ("anthropic_messages", ANTHROPIC, "output_tokens"),
        ("gemini_generate", GEMINI, "candidatesTokenCount"),
        ("openai_chat", OPENAI_CHAT, "completion_tokens"),
        ("openai_responses", OPENAI_RESPONSES, "output_tokens"),
        ("ollama_native", OLLAMA, "eval_count"),
        ("local_openai_compatible", LOCAL, "completion_tokens"),
    ],
)
def test_a_wrong_type_or_negative_count_is_unknown_not_zero(
    dialect: str, base: Raw, field: str, wrong: object
) -> None:
    raw = copy.deepcopy(base)
    raw[field] = wrong

    usage = DIALECTS[dialect](raw)

    assert usage.output_tokens is None


def test_a_cached_count_larger_than_the_whole_is_refused_for_the_split() -> None:
    raw = {"prompt_eval_count": 10, "prompt_eval_cached_count": 400, "eval_count": 5}

    usage = DIALECTS["ollama_native"](raw)

    assert usage.input_uncached_tokens is None
    assert usage.input_cached_tokens is None
    assert usage.output_tokens == 5


@pytest.mark.parametrize(
    ("counts", "expected"),
    [
        # (plain, output, cached, written, total) -> (fresh, cached, written)
        ((900, 80, 300, 0, 1280), (900, 300, 0)),  # 900 + 300 + 80: cached is next to the input
        ((100, 50, 0, 900, 1050), (1000, 0, 900)),  # the 900 written tokens are fresh input
        ((10415, 657, 8113, None, 11072), (2302, 8113, None)),  # 10415 + 657: cached is inside
        ((100, 50, 0, 0, 150), (100, 0, 0)),  # nothing cached: both readings agree
        ((100, 50, 30, 0, 999), (None, 30, None)),  # no reading fits
        ((100, 50, 300, 0, 150), (None, 300, None)),  # 300 cached cannot be inside 100
        ((100, 50, 30, 0, None), (None, 30, None)),  # no total: nothing proves a reading
        ((100, 50, None, 0, 150), (None, None, None)),
    ],
)
def test_the_total_decides_when_the_page_does_not_state_the_convention(
    counts: tuple[int | None, ...], expected: tuple[int | None, ...]
) -> None:
    plain, output, cached, written, total = counts

    usage = by_total(plain, output, cached, written, total)

    got = (usage.input_uncached_tokens, usage.input_cached_tokens, usage.cache_write_tokens)
    assert got == expected
    assert usage.output_tokens == output
