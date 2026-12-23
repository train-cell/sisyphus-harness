"""One normalizer per provider dialect (plan H8, §11.3).

Each function takes the usage object of one provider call and returns a Usage in which fresh
(uncached) and cached input are apart. The dialects count cached tokens differently, so every
function states its convention and the page that says so (all read on 2026-12-23):

- inside: cached tokens are part of the input number, so fresh = input - cached;
- outside: the input number leaves cached tokens out, so fresh = input + cache writes.

A token that was written to the cache was not served from it, so it is fresh input. It is also
reported apart, because it has its own price. A count that the provider did not report is None,
never 0.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from harness_protocol.run_generated import Usage

from harness_eval.usage.common import count_at, make_usage

Raw = Mapping[str, object]


def inside(
    prompt: int | None, cached: int | None, written: int | None = None
) -> tuple[int | None, int | None, int | None]:
    """Fresh, cached and written input when both are parts of the prompt count. A part that is
    larger than the whole is garbled, so it is not kept."""
    if prompt is not None and cached is not None and cached > prompt:
        return None, None, None
    fresh = prompt - cached if prompt is not None and cached is not None else None
    if written is not None and (fresh is None or written > fresh):
        written = None
    return fresh, cached, written


def _openai_shape(raw: Raw, prompt: str, output: str) -> Usage:
    fresh, cached, written = inside(
        count_at(raw, prompt),
        count_at(raw, f"{prompt}_details", "cached_tokens"),
        count_at(raw, f"{prompt}_details", "cache_write_tokens"),
    )
    return make_usage(
        fresh,
        cached,
        count_at(raw, output),
        cache_write=written,
        reasoning=count_at(raw, f"{output}_details", "reasoning_tokens"),
    )


def openai_chat(raw: Raw) -> Usage:
    """Chat Completions. Inside: "Cached tokens are included in `input_tokens`, and reasoning
    tokens are included in `output_tokens`"
    (https://developers.openai.com/api/docs/guides/agents-api/observability); the chat reference
    calls them "Cached tokens present in the prompt"."""
    return _openai_shape(raw, "prompt_tokens", "completion_tokens")


def openai_responses(raw: Raw) -> Usage:
    """Responses API. Inside, the same rule. The example of
    https://developers.openai.com/api/docs/guides/prompt-caching has 12000 input tokens: 4000
    cached, 7000 written and 1000 ordinary ones."""
    return _openai_shape(raw, "input_tokens", "output_tokens")


def openrouter_chat(raw: Raw) -> Usage:
    """OpenRouter. Inside: the details are the "Breakdown of prompt tokens", and the total is the
    sum of prompt and completion (https://openrouter.ai/docs/api/reference/overview). Its reported
    cost is not used: only a dated table may give a cost."""
    return _openai_shape(raw, "prompt_tokens", "completion_tokens")


def anthropic_messages(raw: Raw) -> Usage:
    """Messages API. Outside: total input = cache_read + cache_creation + input_tokens
    (https://platform.claude.com/docs/en/build-with-claude/prompt-caching)."""
    plain = count_at(raw, "input_tokens")
    writes = count_at(raw, "cache_creation_input_tokens")
    return make_usage(
        plain + writes if plain is not None and writes is not None else None,
        count_at(raw, "cache_read_input_tokens"),
        count_at(raw, "output_tokens"),
        cache_write=writes,
    )


def gemini_generate(raw: Raw) -> Usage:
    """Gemini usageMetadata. Inside: the prompt count "includes the number of tokens in the cached
    content"; the total is prompt + tool-use prompt + thoughts + candidates
    (https://aistudio.google.com/api-reference/generate-content).

    The provider leaves a count out when it is zero, but a lost count looks the same. So a missing
    part is taken as zero only when the total proves that nothing else was counted."""
    prompt = count_at(raw, "promptTokenCount")
    tool_use = count_at(raw, "toolUsePromptTokenCount")
    candidates = count_at(raw, "candidatesTokenCount")
    thoughts = count_at(raw, "thoughtsTokenCount")
    total = count_at(raw, "totalTokenCount")
    parts = (prompt, tool_use, candidates, thoughts)
    complete = total is not None and sum(part for part in parts if part is not None) == total
    fresh, cached, _ = inside(prompt, count_at(raw, "cachedContentTokenCount"))
    extra = tool_use if tool_use is not None else (0 if complete else None)
    thought = thoughts if thoughts is not None else (0 if complete else None)
    return make_usage(
        fresh + extra if fresh is not None and extra is not None else None,
        cached,
        candidates + thought if candidates is not None and thought is not None else None,
        reasoning=thoughts,
    )


def ollama_native(raw: Raw) -> Usage:
    """Ollama. Inside for /api/generate: `prompt_eval_cached_count` is the "number of prompt tokens
    read from the cache" (https://github.com/ollama/ollama/blob/main/docs/api.md). /api/chat
    documents no cache count, so its input stays unknown."""
    fresh, cached, _ = inside(
        count_at(raw, "prompt_eval_count"), count_at(raw, "prompt_eval_cached_count")
    )
    return make_usage(fresh, cached, count_at(raw, "eval_count"))


def local_openai_compatible(raw: Raw) -> Usage:
    """llama.cpp and other local servers with the chat shape. Inside when the server reports it
    (https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md); a server that sends
    no details leaves both input counts unknown. Local work is not billed, which is a label and
    not a cost of zero."""
    return _openai_shape(raw, "prompt_tokens", "completion_tokens")


DIALECTS: dict[str, Callable[[Raw], Usage]] = {
    "openai_chat": openai_chat,
    "openai_responses": openai_responses,
    "anthropic_messages": anthropic_messages,
    "gemini_generate": gemini_generate,
    "openrouter_chat": openrouter_chat,
    "ollama_native": ollama_native,
    "local_openai_compatible": local_openai_compatible,
}


def by_total(
    plain: int | None,
    output: int | None,
    cached: int | None,
    written: int | None,
    total: int | None,
) -> Usage:
    """The usage of a report whose page does not say how cached and plain input relate, but which
    gives a total. The sum decides: either the total holds the cached tokens next to the input, or
    the input holds them. When neither fits, or a count is missing, the fresh count is unknown."""
    if plain is None or output is None or cached is None or total is None:
        return make_usage(None, cached, output)
    writes = written or 0
    if total == plain + cached + writes + output:
        return make_usage(plain + writes, cached, output, cache_write=written)
    if total == plain + output and cached + writes <= plain:
        return make_usage(plain - cached, cached, output, cache_write=written)
    return make_usage(None, cached, output)
