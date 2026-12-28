/**
 * What an adapter of a provider has to do (plan §16.4), each point as one trial against a played server. A trial throws when the adapter
 * does not do it. `new-provider.test.ts` holds any adapter against them, and shows for each point an adapter that fails it. The points are
 * the list in `docs/guides/PROVIDERS.md`.
 */
import { deepEqual, equal, match, notEqual, ok } from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import type { ReplayServerOptions } from "@harness/testkit";
import { startReplayServer } from "@harness/testkit";
import type { ModelInfo, ProviderAdapter } from "../../src/providers/types.ts";
import {
  args,
  call,
  calls,
  cassetteOf,
  noWait,
  read,
  request,
  says,
  type TestDialect,
  testModel,
  text,
} from "./replay.ts";

/** What the file of an adapter gives. */
export interface AdapterFile {
  readonly form: TestDialect;
  readonly adapterTo: (url: string, models: readonly ModelInfo[]) => ProviderAdapter;
}

interface Near {
  readonly adapter: ProviderAdapter;
  /** How many requests to a model have come to the server. */
  readonly asked: () => number;
  /** The server is gone from now on. */
  readonly leave: () => Promise<void>;
}

/** A silence in which nothing may come. The answers that wait here are far longer. */
const LONG_MS = 60_000;
const SOON_MS = 5_000;

async function near(
  { form, adapterTo }: AdapterFile,
  turns: unknown[],
  trial: (near: Near) => Promise<void>,
  options: ReplayServerOptions = { sleep: noWait },
): Promise<void> {
  ok(form === "openai" || form === "anthropic", "`form` is openai or anthropic");
  const server = await startReplayServer(cassetteOf(turns), options);
  let isOpen = true;
  const leave = async () => {
    if (isOpen) await server.close();
    isOpen = false;
  };
  try {
    const adapter = adapterTo(server.url, [testModel]);
    await trial({ adapter, asked: () => server.player.requests.length, leave });
  } finally {
    await leave();
  }
}

/** The numbers of a report, in the names of the form. Anthropic counts what it reads from its cache apart, so nothing was read there. */
const usageOf = (form: TestDialect, input: number, output: number) =>
  form === "openai"
    ? { dialect: "openai", prompt_tokens: input, completion_tokens: output }
    : {
        ...{ dialect: "anthropic", input_tokens: input, output_tokens: output },
        ...{ cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };

export const PROVIDER_POINTS = {
  async "an answer comes in pieces, while it is written"(file) {
    // The second piece comes after a minute. Whoever waits for the whole answer shows nothing before.
    await near(
      file,
      [says(text("Καλημέρα, "), text("κόσμε.", LONG_MS))],
      async ({ adapter }) => {
        const stop = new AbortController();
        const attempt = adapter.stream(request("Πες γεια", { signal: stop.signal }));
        const first = (async () => {
          for await (const event of attempt.events)
            if (event.type === "text_delta") return event.delta;
          return null;
        })();
        const seen = await Promise.race([first, pause(SOON_MS, "nothing", { ref: false })]);
        stop.abort();
        equal(seen, "Καλημέρα, ", "the first piece has to be seen before the last one is written");
      },
      {},
    );
    await near(file, [says(text("Καλημέρα, "), text("κόσμε."))], async ({ adapter }) => {
      const attempt = adapter.stream(request("Πες γεια"));
      const { message } = await read(attempt);
      deepEqual(message.content, [{ type: "text", text: "Καλημέρα, κόσμε." }]);
      const { ended, cutByLength } = attempt.wire();
      deepEqual({ ended, cutByLength }, { ended: true, cutByLength: false });
    });
  },

  async "a stop ends the answer at once"(file) {
    await near(
      file,
      [says(text("ένα"), text("δύο", LONG_MS))],
      async ({ adapter }) => {
        const stop = new AbortController();
        const attempt = adapter.stream(request("μέτρα", { signal: stop.signal }));
        const ended = (async () => {
          for await (const event of attempt.events) if (event.type === "text_delta") stop.abort();
          return (await attempt.events.result()).stopReason;
        })();
        const reason = await Promise.race([ended, pause(SOON_MS, "goes on", { ref: false })]);
        equal(reason, "aborted", "a stopped answer ends at once, and says that it was stopped");
      },
      {},
    );
  },

  async "it reports the tokens as the server counts them, and says nothing when the server does"(
    file,
  ) {
    const counted = { ...says(text("ναι")), usage: usageOf(file.form, 120, 7) };
    await near(file, [counted, says(text("όχι"))], async ({ adapter }) => {
      const attempt = adapter.stream(request("πόσο"));
      await read(attempt);
      const usage = attempt.wire().usage;
      deepEqual([usage?.inputTotal, usage?.output], [120, 7]);
      const silent = adapter.stream(request("πόσο"));
      await read(silent);
      // An answer that was not counted is not a free one. So a zero that nobody has said would be a wrong bill.
      notEqual(silent.wire().usage?.output, 0, "a count that nobody gave is null, and never 0");
    });
  },

  async "an error is told with its number, and asked for only once"(file) {
    const refusal = { error: { status: 429, retry_after_ms: 1_500 } };
    await near(
      file,
      [{ chunks: [], finish: refusal }, says(text("never asked for"))],
      async ({ adapter, asked }) => {
        const attempt = adapter.stream(request("x"));
        equal((await read(attempt)).message.stopReason, "error");
        equal(attempt.http()?.status, 429);
        ok((attempt.http()?.retryAfterMs ?? 0) >= 1_500, "how long to wait is passed on");
        // The run decides whether to ask again, because each request takes from the limit of money.
        equal(asked(), 1, "an adapter does not ask again by itself");
      },
    );
  },

  async "an answer that breaks off is no answer, and its call is not whole"(file) {
    const broken = { chunks: [call("c1", "read"), args('{"path":"a"}')], finish: "cut" };
    await near(file, [broken], async ({ adapter }) => {
      const attempt = adapter.stream(request("διάβασε"));
      equal((await read(attempt)).message.stopReason, "error");
      equal(attempt.wire().ended, false);
      ok(
        attempt.wire().calls.every(({ complete }) => !complete),
        "half of a call must never look like a whole one",
      );
    });
  },

  async "a call of a tool comes as the model wrote it"(file) {
    const raw = '{ "path" : "σημείωση.md",\n "n": 1.50 }';
    const turn = calls(call("c1", "read"), args(raw.slice(0, 9)), args(raw.slice(9)));
    await near(file, [turn], async ({ adapter }) => {
      const attempt = adapter.stream(request("διάβασε"));
      await read(attempt);
      const seen = attempt.wire().calls.map((one) => [one.id, one.name, one.args, one.complete]);
      deepEqual(seen, [["c1", "read", raw, true]]);
    });
  },

  async "a feature that the provider does not have is an error with its words"(file) {
    const message = "this model does not support tools";
    const refusal = { chunks: [], finish: { error: { status: 400, message } } };
    await near(file, [refusal, says(text("without tools"))], async ({ adapter, asked, leave }) => {
      const attempt = adapter.stream(request("διάβασε"));
      const { message: end } = await read(attempt);
      equal(end.stopReason, "error", "a refusal is never an empty answer");
      match(end.errorMessage ?? "", /does not support tools/);
      equal(attempt.http()?.status, 400);
      equal(asked(), 1, "it does not leave the feature out and ask again in silence");
      equal(adapter.model("another"), null, "a model that nobody has set up is null");
      const list = () => adapter.listModels(new AbortController().signal);
      deepEqual(await list(), [testModel.id]);
      await leave();
      const without = await list().then(
        (models) => `a list of ${models.length}`,
        () => "an error",
      );
      equal(without, "an error", "a list that is not there is an error, and never an empty list");
    });
  },

  async "nothing is sent before the limits have said yes"(file) {
    await near(file, [says(text("never asked for"))], async ({ adapter, asked }) => {
      const attempt = adapter.stream(request("x", { admit: async () => null }));
      equal((await read(attempt)).message.stopReason, "error");
      equal(asked(), 0, "without a reservation no request leaves");
      equal(attempt.http(), null, "what was never sent has no answer");
    });
  },
} satisfies Record<string, (file: AdapterFile) => Promise<void>>;

export type ProviderPoint = keyof typeof PROVIDER_POINTS;
