/**
 * Each form of a provider is asked with its own adapter: the second form of OpenAI, `/v1/responses`, is not the chat form under another
 * name. Only a server on this computer is asked here,
 * without a key, so no request leaves the computer.
 */
import type { ModelInfo } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import type { Dialect } from "../src/models/settings.ts";
import { directAdapterOf } from "../src/work/provider.ts";

const info: ModelInfo = { id: "m", contextWindow: 1_000, maxOutputTokens: 100, price: null };
const HERE = "http://127.0.0.1:9";

describe("the form of a provider decides its adapter", () => {
  it.each<[Dialect, string]>([
    ["openai", "openai-completions"],
    ["openai-responses", "openai-responses"],
    ["anthropic", "anthropic-messages"],
  ])("%s is asked as %s", (dialect, asked) => {
    const base_url = dialect === "anthropic" ? HERE : `${HERE}/v1`;
    const provider = { id: "here", dialect, base_url, secret: null, models: [] };
    expect(directAdapterOf(provider, info).dialects).toEqual([asked]);
  });
});
