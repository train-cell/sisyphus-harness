/**
 * An adapter for a new provider, held against the list of what a provider has to do (plan §16.4). Without a name it is the example in
 * `templates/provider`. With one it is yours:
 *
 *   ADAPTER=PATH/adapter.ts pnpm exec vitest run packages/runtime/test/providers/new-provider.test.ts
 *
 * The server is played on this computer, so it needs no key and no account.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { describe, expect, it } from "vitest";
import * as example from "../../../../templates/provider/adapter.ts";
import { anthropicCompatible } from "../../src/providers/adapter.ts";
import type { ModelAttempt, ModelRequest, ProviderAdapter } from "../../src/providers/types.ts";
import {
  type AdapterFile,
  PROVIDER_POINTS,
  type ProviderPoint,
} from "../support/provider-points.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const named = process.env.ADAPTER ?? "templates/provider/adapter.ts";
const yours: AdapterFile = await import(pathToFileURL(resolve(ROOT, named)).href);
const points = Object.entries(PROVIDER_POINTS);

describe(`the adapter ${named}`, () => {
  it.each(points)("%s", async (_point, trial) => {
    await trial(yours);
  });
});

describe("the other form", () => {
  it.each(points)("%s", async (_point, trial) => {
    await trial({
      form: "anthropic",
      adapterTo: (baseUrl, models) => anthropicCompatible({ id: "other", baseUrl, models }),
    });
  });
});

type Stream = (request: ModelRequest) => ModelAttempt;

/** The example with another `stream`, as somebody could have written it. */
const wrong = (change: (stream: Stream) => Stream, more: Partial<ProviderAdapter> = {}) => ({
  ...example,
  adapterTo: (...given: Parameters<AdapterFile["adapterTo"]>) => {
    const good = example.adapterTo(...given);
    return { ...good, stream: change((request) => good.stream(request)), ...more };
  },
});

/** An attempt whose events come from somewhere else. */
function told(attempt: ModelAttempt, tell: (out: AssistantMessageEventStream) => Promise<void>) {
  const events = createAssistantMessageEventStream();
  void tell(events).finally(() => events.end());
  return { ...attempt, events };
}

const same = (stream: Stream) => stream;
const wire = (change: (report: ReturnType<ModelAttempt["wire"]>) => object) => (stream: Stream) =>
  ((request) => {
    const attempt = stream(request);
    return { ...attempt, wire: () => ({ ...attempt.wire(), ...change(attempt.wire()) }) };
  }) as Stream;

/** For each point an adapter that does everything but this one thing. */
const WRONG: Record<ProviderPoint, AdapterFile> = {
  "an answer comes in pieces, while it is written": wrong(
    (stream) => (request) =>
      told(stream(request), async (out) => {
        const all = [];
        for await (const event of stream(request).events) all.push(event);
        for (const event of all) out.push(event);
      }),
  ),
  "a stop ends the answer at once": wrong(
    (stream) => (request) => stream({ ...request, signal: new AbortController().signal }),
  ),
  "it reports the tokens as the server counts them, and says nothing when the server does": wrong(
    wire(({ usage }) => ({
      usage: usage ?? { inputTotal: 0, inputCached: 0, inputFresh: 0, output: 0 },
    })),
  ),
  "an error is told with its number, and asked for only once": wrong((stream) => (request) => {
    const first = stream(request);
    return told(first, async (out) => {
      for await (const event of first.events) {
        if (event.type !== "error") out.push(event);
        else for await (const again of stream(request).events) out.push(again);
      }
    });
  }),
  "an answer that breaks off is no answer, and its call is not whole": wrong(
    wire(({ calls }) => ({ calls: calls.map((one) => ({ ...one, complete: true })) })),
  ),
  "a call of a tool comes as the model wrote it": wrong(
    wire(({ calls }) => ({
      calls: calls.map((one) => ({ ...one, args: JSON.stringify(JSON.parse(one.args)) })),
    })),
  ),
  "a feature that the provider does not have is an error with its words": wrong(same, {
    listModels: async () => [],
  }),
  "nothing is sent before the limits have said yes": wrong(
    (stream) => (request) =>
      stream({
        ...request,
        admit: async () => ({ chargeId: "nobody-said-yes", maxOutputTokens: 1_000 }),
      }),
  ),
};

describe("an adapter that does one thing wrong", () => {
  it.each(points)("does not pass: %s", async (point, trial) => {
    await expect(trial(WRONG[point as ProviderPoint])).rejects.toThrow();
  });
});

it("the guide names each point with its test, and no other", () => {
  const guide = readFileSync(resolve(ROOT, "docs/guides/PROVIDERS.md"), "utf8");
  const list = guide.split("## A new provider")[1]?.split("\n## ")[0] ?? "";
  const rows = [...list.matchAll(/^\| \*\*(.+?)\*\* \|/gm)].map(([, name]) => name);
  expect(rows).toEqual(points.map(([name]) => name));
});
