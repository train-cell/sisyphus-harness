/** The replay with a kernel that says things in a wrong order, twice or not at all (plan Appendix C "Proof"). */
import { type FollowOptions, type KernelClient, KernelError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { KernelLine } from "../src/sessions.ts";
import { LiveBuffer } from "../src/stream/buffer.ts";
import { follow } from "../src/stream/follow.ts";
import { sseOf, within } from "../src/stream/sse.ts";
import type { Run, RunEvent, StreamMessage } from "../src/wire.ts";

const eventAt = (run_seq: number): RunEvent =>
  ({
    run_id: "run-1",
    run_seq,
    event_type: "token_delta",
    payload: { text: `${run_seq}` },
  }) as unknown as RunEvent;
const runAt = (last_seq: number): Run => ({ run_id: "run-1", last_seq }) as unknown as Run;

const lost = () =>
  new KernelError({ code: "ERR_CONNECTION_LOST", message: "gone", outcome: "unknown_outcome" });

type Live = (options: FollowOptions, after: number) => AsyncIterable<RunEvent>;

/** A kernel whose record goes up to `last()`, and whose live events are whatever `live` says. */
function kernelOf(last: () => number, live: Live, log: string[] = []): KernelLine {
  const client = {
    call: async (method: string, params: { after_seq?: number }) => {
      log.push(method === "run.events" ? `${method} ${params.after_seq}` : method);
      if (method === "run.get") return runAt(last());
      const after = params.after_seq ?? 0;
      const events = Array.from({ length: Math.min(3, last() - after) }, (_, at) =>
        eventAt(after + at + 1),
      );
      return { run_id: "run-1", events, last_seq: after + events.length, head_seq: last() };
    },
    follow: (_run: string, after: number, options: FollowOptions) => live(options, after),
    close: () => undefined,
  };
  return new KernelLine(() => Promise.resolve(client as unknown as KernelClient));
}

const forever = (signal: AbortSignal | undefined) =>
  new Promise<void>((done) => signal?.addEventListener("abort", () => done(), { once: true }));

async function readTo(
  messages: AsyncGenerator<StreamMessage, void>,
  last: number,
): Promise<string[]> {
  const seen: string[] = [];
  for await (const message of messages) {
    if (message.type === "event") seen.push(`${message.event.run_seq}`);
    else if (message.type === "reset") seen.push(`reset ${message.cursor} ${message.why}`);
    else seen.push(message.type);
    if (message.type === "event" && message.event.run_seq === last) break;
  }
  return seen;
}

/** Something that has not happened yet. */
function moment(): { readonly come: Promise<void>; readonly now: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { come: promise, now: resolve };
}

const start = (
  line: KernelLine,
  more: { after?: number; limits?: { events: number; bytes: number } } = {},
) =>
  follow({
    line,
    runId: "run-1",
    after: 0,
    signal: new AbortController().signal,
    pauseMs: () => 1,
    ...more,
  });

describe("the replay", () => {
  it("drops what comes twice, from the record and from the live events", async () => {
    const line = kernelOf(
      () => 5,
      async function* (options) {
        for (const seq of [4, 5, 5, 6, 6, 5, 7]) yield eventAt(seq);
        await forever(options.signal);
      },
    );
    expect(await readTo(start(line), 7)).toEqual(["1", "2", "3", "4", "5", "live", "6", "7"]);
  });

  it("reads what the live events leave out from the record, and only that", async () => {
    let last = 2;
    const log: string[] = [];
    const caughtUp = moment();
    const line = kernelOf(
      () => last,
      async function* (options, after) {
        if (after > 2) await forever(options.signal);
        await caughtUp.come;
        last = 6;
        for (const seq of [3, 6]) yield eventAt(seq);
        await forever(options.signal);
      },
      log,
    );
    const messages = start(line);
    for (let at = 0; at < 3; at += 1) await messages.next();
    caughtUp.now();
    expect(await readTo(messages, 6)).toEqual(["3", "4", "5", "6"]);
    expect(log.filter((one) => one.startsWith("run.events"))).toEqual([
      "run.events 0",
      "run.events 3",
    ]);
  });

  it("begins at a snapshot when more has gathered than there is room for", async () => {
    let last = 1;
    const [caughtUp, gathered] = [moment(), moment()];
    const line = kernelOf(
      () => last,
      async function* (options) {
        await caughtUp.come;
        for (last = 2; last < 20; last += 1) yield eventAt(last);
        yield eventAt(last);
        gathered.now();
        await forever(options.signal);
      },
    );
    const messages = start(line, { limits: { events: 4, bytes: 1_000_000 } });
    await messages.next();
    expect((await messages.next()).value).toEqual({ type: "live", cursor: 1 });
    caughtUp.now();
    await gathered.come;
    const reset = (await messages.next()).value;
    expect(reset).toMatchObject({ type: "reset", why: "overflow", cursor: 20 });
    await messages.return();
  });

  it("counts bytes too, and gives what comes after a reset", async () => {
    const buffer = new LiveBuffer({ events: 100, bytes: 10 });
    const put = (seq: number, bytes: number) =>
      buffer.put({ kind: "event", event: eventAt(seq), bytes });
    const { signal } = new AbortController();
    put(1, 6);
    put(2, 6);
    put(3, 6);
    expect(await buffer.take(signal)).toEqual({ kind: "overflow" });
    expect(await buffer.take(signal)).toMatchObject({ event: { run_seq: 3 } });
    buffer.put({ kind: "end" });
    buffer.fail(new Error("later"));
    expect(await buffer.take(signal)).toEqual({ kind: "end" });
    await expect(buffer.take(signal)).rejects.toThrow("later");
    const over = AbortSignal.abort();
    expect(await buffer.take(over)).toBeNull();
  });

  it("says once that the kernel is lost, and gives up when it stays away", async () => {
    const away = new KernelLine(() => Promise.reject(lost()));
    const seen: string[] = [];
    const read = async () => {
      for await (const { type } of start(away)) seen.push(type);
    };
    await expect(read()).rejects.toThrow("gone");
    expect(seen).toEqual(["lost"]);
  });

  it("does not turn in circles when the record itself has a hole", async () => {
    const log: string[] = [];
    const line = kernelOf(
      () => 9,
      async function* (options) {
        yield* [];
        await forever(options.signal);
      },
      log,
    );
    const client = await line.client();
    client.call = (async (method: string) => {
      log.push(method);
      return method === "run.get"
        ? runAt(9)
        : { run_id: "run-1", events: [eventAt(1), eventAt(4)], last_seq: 4, head_seq: 9 };
    }) as unknown as typeof client.call;
    await expect(readTo(start(line), 9)).rejects.toMatchObject({ code: "ERR_FOLLOW_RESET" });
    expect(log.length).toBeLessThan(20);
  });

  it("ends without a word when the reader has gone", async () => {
    const end = new AbortController();
    const line = kernelOf(
      () => 1,
      async function* (options) {
        yield* [];
        await forever(options.signal);
      },
    );
    const messages = follow({ line, runId: "run-1", after: 0, signal: end.signal });
    await messages.next();
    await messages.next();
    const next = messages.next();
    end.abort();
    expect(await next).toEqual({ done: true, value: undefined });
  });
});

describe("the text of the event stream", () => {
  it("has one line for each message, whatever is in it, and a number only where the cursor moves", () => {
    const text = "α\nevent: ended\ndata: {}\n\nω\u2028\r";
    const event = { ...eventAt(7), payload: { text } } as RunEvent;
    const lines = sseOf({ type: "event", event }).split("\n");
    expect(lines).toHaveLength(5);
    expect(lines.slice(0, 2)).toEqual(["id: 7", "event: event"]);
    expect(lines.slice(3)).toEqual(["", ""]);
    expect((JSON.parse((lines[2] ?? "").slice(6)) as { event: RunEvent }).event.payload).toEqual({
      text,
    });
    expect(lines[2]).not.toContain("\r");
    expect(sseOf({ type: "reset", why: "expired", cursor: 9, run: runAt(9) })).toMatch(/^id: 9\n/);
    for (const type of ["live", "ended"] as const)
      expect(sseOf({ type, cursor: 3 })).toBe(`event: ${type}\ndata: {"cursor":3}\n\n`);
  });

  it("waits only so long for the next message, and does not lose it", async () => {
    const late = new Promise<string>((done) => setTimeout(done, 40, "da"));
    expect(await within(late, 1)).toBeNull();
    expect(await within(late, 5_000)).toBe("da");
  });
});
