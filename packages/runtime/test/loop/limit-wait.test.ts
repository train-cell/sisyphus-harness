/**
 * A provider that takes nothing more until a time that it names: a run ends then, unless somebody has allowed it to wait. It waits inside of
 * itself, so its model, its budget and its conversation stay, and it can be stopped at any moment.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { LimitWait } from "../../src/loop/model-call.ts";
import { anthropicSse, closeRawServers, rawServer } from "../support/raw-server.ts";
import { adapterFor, closeReplays, DIALECTS, replay, says, text } from "../support/replay.ts";
import { closePlaces, closeTasks, lines, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closeRawServers);
afterEach(closePlaces);
afterAll(closeTasks);

const HOUR = 3_600_000;
/** The longest that a cassette can say. A run by itself waits for two minutes at most. */
const LONG = 600_000;
const done = says(text("Έτοιμο"));
const limited = (retry_after_ms: number | undefined) => ({
  chunks: [],
  finish: {
    error: { status: 429, ...(retry_after_ms === undefined ? {} : { retry_after_ms }) },
  },
});
const long = { caps: { max_wall_ms: 10 * HOUR } };

/** Somebody who allows every wait, and remembers what was asked. */
function patient(says = true) {
  const asked: LimitWait[] = [];
  const mayWait = async (wait: LimitWait) => {
    asked.push(wait);
    return says;
  };
  return { asked, mayWait };
}

describe.each(DIALECTS)("a limit whose end is known, through %s", (dialect) => {
  it("is waited for when somebody allows it, and the same run goes on with the same request", async () => {
    const { adapter, server } = await replay(dialect, [limited(LONG), done]);
    const { asked, mayWait } = patient();
    const { receipt, events, at, answer } = await run(adapter, { contract: long, mayWait });
    expect([receipt.terminal_state, answer]).toEqual(["succeeded", "Έτοιμο"]);
    expect(at.clock.slept).toEqual([LONG]);
    expect(asked).toMatchObject([
      { reason: "provider_rate_limit", waitMs: LONG, fits: true, said: expect.any(String) },
    ]);
    const [first, second] = server.player.requests;
    expect(second?.request.messages).toEqual(first?.request.messages);
    // Whoever looks from another place sees until when.
    const [waits] = payloads(events, "retry");
    expect(waits).toMatchObject({ reason: "provider_rate_limit", status: 429 });
    expect(Date.parse(String(waits?.until))).toBe(asked[0]?.untilMs);
  });

  it("ends the run when nobody allows it, as before", async () => {
    for (const deps of [{}, { mayWait: patient(false).mayWait }]) {
      const { adapter, server } = await replay(dialect, [limited(LONG), done]);
      const { receipt, at } = await run(adapter, { contract: long, ...deps });
      expect(receipt.state_reason).toBe("provider_rate_limit");
      expect(server.player.requests).toHaveLength(1);
      expect(at.clock.slept).toEqual([]);
    }
  });
});

describe("what is waited for", () => {
  it("not a short wait, which every run does by itself", async () => {
    const { adapter } = await replay("openai", [limited(20_000), done]);
    const { asked, mayWait } = patient();
    const { receipt, at } = await run(adapter, { mayWait });
    expect(receipt.terminal_state).toBe("succeeded");
    expect([asked, at.clock.slept]).toEqual([[], [20_000]]);
  });

  it("a limit that comes again and again, and never less than a minute", async () => {
    const turns = [...Array.from({ length: 5 }, () => limited(1_000)), done];
    const { adapter, server } = await replay("openai", turns);
    const { asked, mayWait } = patient();
    const settings = {
      retry: { max_attempts: 1, backoff_base_ms: 1, retry_on: ["rate_limit" as const] },
    };
    const { receipt, at } = await run(adapter, { contract: long, mayWait, settings });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.player.requests).toHaveLength(6);
    // One repeat of its own, one wait, and then the repeats begin anew.
    expect(at.clock.slept).toEqual([1_000, 60_000, 1_000, 60_000, 1_000]);
    expect(asked).toHaveLength(2);
  });

  it("a limit of money when the provider names the day", async () => {
    const message =
      "You have reached your specified API usage limits. You will regain access on 2099-01-01 at 00:00 UTC.";
    const refused = {
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }),
    };
    const server = await rawServer(refused, { body: anthropicSse([]) });
    const { asked, mayWait } = patient(false);
    const { receipt } = await run(adapterFor("anthropic", server.url), {
      ...{ contract: long, mayWait },
    });
    expect(receipt.state_reason).toBe("provider_quota");
    // The run has far less time than that, and whoever is asked hears it.
    expect(asked).toMatchObject([
      { reason: "provider_quota", untilMs: Date.UTC(2099, 0, 1), fits: false, said: message },
    ]);
  });

  it("nothing whose end nobody knows, and no other failure", async () => {
    for (const refusal of [
      limited(undefined),
      { chunks: [], finish: { error: { status: 429, message: "insufficient_quota" } } },
      { chunks: [], finish: { error: { status: 503, retry_after_ms: LONG } } },
      { chunks: [], finish: { error: { status: 400, message: "no" } } },
    ]) {
      const { adapter } = await replay(
        "openai",
        Array.from({ length: 5 }, () => refusal),
      );
      const { asked, mayWait } = patient();
      const { receipt } = await run(adapter, { contract: long, mayWait });
      expect(receipt.terminal_state).toBe("failed");
      expect(asked).toEqual([]);
    }
  });

  it("nothing that a provider calls final", async () => {
    const server = await rawServer({
      status: 429,
      headers: {
        "content-type": "application/json",
        ...{ "retry-after": "7200", "x-should-retry": "false" },
      },
      body: JSON.stringify({ error: { message: "Too many requests." } }),
    });
    const { asked, mayWait } = patient();
    const { receipt } = await run(adapterFor("openai", server.url), { contract: long, mayWait });
    expect([receipt.state_reason, asked]).toEqual(["provider_rate_limit", []]);
  });
});

describe("the limits of the run while it waits", () => {
  it("a wait that is longer than the run may last is not begun, also with a yes", async () => {
    const { adapter, server } = await replay("openai", [limited(LONG), done]);
    const { asked, mayWait } = patient();
    const contract = { caps: { max_wall_ms: LONG / 2 } };
    const { receipt, at } = await run(adapter, { contract, mayWait });
    expect(receipt).toMatchObject({ state_reason: "provider_rate_limit" });
    expect(asked).toMatchObject([{ fits: false }]);
    expect([server.player.requests.length, at.clock.slept]).toEqual([1, []]);
  });

  it("a stop ends it at once", async () => {
    const { adapter, server } = await replay("openai", [limited(LONG), done]);
    const stop = new AbortController();
    const { events } = await run(adapter, {
      ...{ contract: long, signal: stop.signal, mayWait: patient().mayWait },
      observe: (written) => {
        if (written.kind === "event" && written.event.payload.phase === "retry") stop.abort();
      },
    });
    expect(lines(events).at(-1)).toBe("error cancelled");
    expect(server.player.requests).toHaveLength(1);
  });

  it("a stop while somebody is asked ends it too", async () => {
    const { adapter, server } = await replay("openai", [limited(LONG), done]);
    const stop = new AbortController();
    const { events } = await run(adapter, {
      ...{ contract: long, signal: stop.signal },
      mayWait: async (_wait, signal) => {
        stop.abort();
        return !signal.aborted;
      },
    });
    expect(lines(events).at(-1)).toBe("error cancelled");
    // The person has ended it, and not the provider.
    expect(payloads(events, "refused")).toEqual([]);
    expect(server.player.requests).toHaveLength(1);
  });

  it("its place at the model is free for others while it waits", async () => {
    const { adapter } = await replay("openai", [limited(LONG), done]);
    let taken = 0;
    const seen: number[] = [];
    const line = {
      enter: async () => {
        let mine = 1;
        taken += mine;
        // Somebody who has left can say so once more.
        return () => {
          taken -= mine;
          mine = 0;
        };
      },
    };
    const mayWait = async () => {
      seen.push(taken);
      return true;
    };
    const { receipt } = await run(adapter, { contract: long, line, mayWait });
    expect([receipt.terminal_state, seen, taken]).toEqual(["succeeded", [0], 0]);
  });
});
