"""One normalizer per provider dialect (plan H8, §11.3).

Each function takes the usage object of one provider call and returns a Usage in which fresh
(uncached) and cached input are apart. The dialects count cached tokens differently, so every
function states its convention:

- inside: cached tokens are part of the input number, so fresh = input - cached;
- outside: the input number leaves cached tokens out, so fresh = input + cache writes;
- not stated: the cached count is kept, but the fresh count stays unknown (None).

A count that the provider did not report is None, never 0.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import count_at, make_usage

Raw = Mapping[str, object]


def _inside(prompt: int | None, cached: int | None) -> tuple[int | None, int | None]:
    """Cached tokens are inside the prompt. A cached count above the prompt is refused."""
    if prompt is not None and cached is not None and cached > prompt:
        return None, None
    fresh = prompt - cached if prompt is not None and cached is not None else None
    return fresh, cached


def _not_stated(cached: int | None) -> tuple[None, int | None]:
    """The convention is not stated, so the fresh count is unknown. The cached count is kept."""
    return None, cached


def openai_chat(raw: Raw) -> Usage:
    """Chat Completions: prompt_tokens, completion_tokens and the cached count in details."""
    prompt = count_at(raw, "prompt_tokens")
    cached = count_at(raw, "prompt_tokens_details", "cached_tokens")
    # The reference says cached tokens are "present in the prompt", so a larger count is garbled.
    if prompt is not None and cached is not None and cached > prompt:
        return make_usage(None, None, count_at(raw, "completion_tokens"))
    fresh, kept = _not_stated(cached)
    return make_usage(
        fresh,
        kept,
        count_at(raw, "completion_tokens"),
        reasoning=count_at(raw, "completion_tokens_details", "reasoning_tokens"),
    )


def openai_responses(raw: Raw) -> Usage:
    """Responses API: input_tokens, output_tokens and the cached count in input_tokens_details."""
    fresh, cached = _not_stated(count_at(raw, "input_tokens_details", "cached_tokens"))
    return make_usage(
        fresh,
        cached,
        count_at(raw, "output_tokens"),
        reasoning=count_at(raw, "output_tokens_details", "reasoning_tokens"),
    )


def anthropic_messages(raw: Raw) -> Usage:
    """Messages API. Verified on the prompt-caching page: input_tokens leaves out cache reads and
    writes, so total input = cache_read + cache_creation + input_tokens. A write was not served
    from the cache, so it counts as fresh input."""
    fresh_part = count_at(raw, "input_tokens")
    writes = count_at(raw, "cache_creation_input_tokens")
    fresh = fresh_part + writes if fresh_part is not None and writes is not None else None
    return make_usage(
        fresh,
        count_at(raw, "cache_read_input_tokens"),
        count_at(raw, "output_tokens"),
    )


def gemini_generate(raw: Raw) -> Usage:
    """Gemini usageMetadata. Cached is inside the prompt count (implied by the official example,
    not stated as a rule). Thinking is billed at the output rate, so it is added to the output."""
    fresh, cached = _inside(
        count_at(raw, "promptTokenCount"), count_at(raw, "cachedContentTokenCount")
    )
    candidates = count_at(raw, "candidatesTokenCount")
    thoughts = count_at(raw, "thoughtsTokenCount")
    output = candidates + thoughts if candidates is not None and thoughts is not None else None
    return make_usage(fresh, cached, output, reasoning=thoughts)


def openrouter_chat(raw: Raw) -> Usage:
    """OpenRouter uses the chat shape. Its reported cost is not used: only a dated table may give
    a cost. The convention of cached tokens is not stated, so the fresh count stays unknown."""
    return openai_chat(raw)


def ollama_native(raw: Raw) -> Usage:
    """Ollama /api/generate reports prompt_eval_cached_count; /api/chat reports no cache count.
    Cached is inside the prompt count (implied by the wording of the reference)."""
    fresh, cached = _inside(
        count_at(raw, "prompt_eval_count"), count_at(raw, "prompt_eval_cached_count")
    )
    return make_usage(fresh, cached, count_at(raw, "eval_count"))


def local_openai_compatible(raw: Raw) -> Usage:
    """llama.cpp and oMLX style servers report no cache count, so both input counts are unknown.
    Local work is not billed; that is a label, not a cost of zero."""
    return make_usage(None, None, count_at(raw, "completion_tokens"))


DIALECTS: dict[str, Callable[[Raw], Usage]] = {
    "openai_chat": openai_chat,
    "openai_responses": openai_responses,
    "anthropic_messages": anthropic_messages,
    "gemini_generate": gemini_generate,
    "openrouter_chat": openrouter_chat,
    "ollama_native": ollama_native,
    "local_openai_compatible": local_openai_compatible,
}


def cache_read_only(cache_read: int | None, output: int | None) -> Usage:
    """A recording that reports a cache-read count but not how it relates to the input count.
    The cached count is kept; the fresh count is unknown because the convention is not stated.
    Used by the Pi, Hermes and Antigravity adapters."""
    return make_usage(None, cache_read, output)
