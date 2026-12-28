/**
 * What the refusals of the providers mean for a run: ask again, wait, shorten, or end. The bodies are those of their own pages, read on
 * 2026-12-28 (no real provider was asked):
 *
 * - https://developers.openai.com/api/docs/guides/error-codes and …/guides/rate-limits
 * - https://platform.claude.com/docs/en/api/errors and …/api/rate-limits
 *
 * The words of Gemini, llama.cpp, LM Studio and Ollama for a request that is too long stand on no page that was read. They are the ones that
 * the vendor client has collected (`@earendil-works/pi-ai/dist/utils/overflow.js`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type AttemptFailure,
  classify,
  THINKING_NOT_TAKEN,
  TOO_LARGE_REASON,
} from "../../src/retry/policy.ts";
import { closeRawServers, rawServer } from "../support/raw-server.ts";
import { adapterFor, read, request, type TestDialect } from "../support/replay.ts";

afterEach(closeRawServers);

/** What a run makes of this refusal, over a real connection and the client of the vendor. */
async function madeOf(
  dialect: TestDialect,
  status: number,
  error: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<AttemptFailure> {
  const body = JSON.stringify(dialect === "anthropic" ? { type: "error", error } : { error });
  const server = await rawServer({
    status,
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  const attempt = adapterFor(dialect, server.url).stream(request("Γεια"));
  const { message } = await read(attempt);
  expect(message.stopReason).toBe("error");
  return classify(attempt, message.errorMessage ?? "", false);
}

const OPENAI = ["openai", "openai-responses"] as const;
const SPENT = [
  "billing_not_active",
  "credit_balance_exhausted",
  "api_key_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
];

describe.each(OPENAI)("OpenAI through %s", (dialect) => {
  it.each(SPENT)("%s is no limit that passes by itself, so nobody asks again", async (code) => {
    const error = { message: "You cannot go on now.", type: "requests", param: null, code };
    expect(await madeOf(dialect, 429, error)).toMatchObject({
      ...{ kind: null, reason: "provider_quota", untilMs: null },
    });
  });

  it.each(["slow_down", "rate_limit_exceeded"])("%s passes", async (code) => {
    const error = { message: "Slow down.", type: "rate_limit_error", param: null, code };
    expect(await madeOf(dialect, 429, error, { "retry-after": "7" })).toMatchObject({
      ...{ kind: "rate_limit", reason: "provider_rate_limit", retryAfterMs: 7_000 },
    });
  });

  it("a conversation that is too long is one, also when only its words say so", async () => {
    const message =
      "Your input exceeds the context window of this model. Please adjust your input and try again.";
    for (const code of ["context_length_exceeded", null]) {
      const error = { message, type: "invalid_request_error", param: "input", code };
      expect((await madeOf(dialect, 400, error)).reason).toBe(TOO_LARGE_REASON);
    }
  });
});

it("closed thinking that OpenAI cannot read is left out, and the rest goes again", async () => {
  const error = {
    message: "The encrypted content could not be verified.",
    ...{ type: "invalid_request_error", param: "input[2]", code: "invalid_encrypted_content" },
  };
  expect((await madeOf("openai-responses", 400, error)).reason).toBe(THINKING_NOT_TAKEN);
});

describe("Anthropic", () => {
  const again = "You will regain access on 2027-01-01 at 00:00 UTC.";
  const AGAIN = Date.UTC(2027, 0, 1);
  const zone = process.env.TZ;
  // The provider names a time of UTC, wherever this computer stands.
  beforeAll(() => {
    process.env.TZ = "Asia/Tokyo";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("the cap of a month looks like a limit of a minute, and says when it ends", async () => {
    const error = {
      type: "rate_limit_error",
      message: `You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. ${again}`,
      details: { error_code: "enforced_spend_limit_reached" },
    };
    expect(await madeOf("anthropic", 429, error)).toMatchObject({
      ...{ kind: null, reason: "provider_quota", untilMs: AGAIN },
    });
  });

  it.each(["specified API", "specified workspace API"])(
    "a limit that the owner has set (%s) comes as a bad request",
    async (which) => {
      const message = `You have reached your ${which} usage limits. ${again}`;
      expect(
        await madeOf("anthropic", 400, { type: "invalid_request_error", message }),
      ).toMatchObject({ kind: null, reason: "provider_quota", untilMs: AGAIN });
    },
  );

  it("a sharp rise passes after the time that it names", async () => {
    const details = { error_code: "ramp_limit_exceeded" };
    const error = { type: "rate_limit_error", message: "Your usage rose too fast.", details };
    expect(await madeOf("anthropic", 429, error, { "retry-after": "12" })).toMatchObject({
      ...{ kind: "rate_limit", retryAfterMs: 12_000, untilMs: null },
    });
  });

  it("a bill that is not paid is a matter for the owner", async () => {
    const error = { type: "billing_error", message: "Check your payment details." };
    expect(await madeOf("anthropic", 402, error)).toMatchObject({
      ...{ kind: null, reason: "provider_quota", untilMs: null },
    });
  });

  it("too many bytes and too many tokens are both a request that is too large", async () => {
    const bytes = { type: "request_too_large", message: "Request exceeds the maximum size" };
    expect((await madeOf("anthropic", 413, bytes)).reason).toBe(TOO_LARGE_REASON);
    const message = "prompt is too long: 213462 tokens > 200000 maximum";
    const tokens = { type: "invalid_request_error", message };
    expect((await madeOf("anthropic", 400, tokens)).reason).toBe(TOO_LARGE_REASON);
  });
});

it.each([
  "The input token count (1196265) exceeds the maximum number of tokens allowed (1048575).",
  "the request exceeds the available context size, try increasing it",
  "The number of tokens to keep from the initial prompt is greater than the context length.",
  "prompt too long; exceeded max context length by 812 tokens",
  "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens.",
])("a server with the form of OpenAI says it in its own words: %s", async (message) => {
  expect((await madeOf("openai", 400, { message, code: 400 })).reason).toBe(TOO_LARGE_REASON);
});

describe("a word of the provider about asking again", () => {
  it.each(["openai", "openai-responses", "anthropic"] as const)(
    "x-should-retry: false counts for every failure, through %s",
    async (dialect) => {
      const error = { type: "api_error", message: "An error of our own." };
      const no = { "x-should-retry": "false", "retry-after": "1" };
      expect(await madeOf(dialect, 500, error, no)).toMatchObject({
        ...{ kind: null, reason: "provider_error" },
      });
      expect(await madeOf(dialect, 429, error, no)).toMatchObject({
        ...{ kind: null, reason: "provider_rate_limit", retryAfterMs: 1_000 },
      });
      // The other word makes nothing possible that a run does not do by itself.
      expect((await madeOf(dialect, 400, error, { "x-should-retry": "true" })).kind).toBeNull();
      for (const headers of [{}, { "x-should-retry": "true" }])
        expect((await madeOf(dialect, 500, error, headers)).kind).toBe("server_error");
    },
  );
});

it.each(["openai", "openai-responses", "anthropic"] as const)(
  "half a sign in its words is the picture of one, because the record takes none, through %s",
  async (dialect) => {
    const message = `Όχι ${String.fromCharCode(0xd83d)}`;
    const { said } = await madeOf(dialect, 400, { type: "invalid_request_error", message });
    expect(said).toBe("Όχι \ufffd");
  },
);
