/** The replay when the live events come in a wrong order, twice or not at all (plan Appendix C "Proof"). The kernel is the real one. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KernelLine } from "../src/sessions.ts";
import { LiveBuffer } from "../src/stream/buffer.ts";
import { follow } from "../src/stream/follow.ts";
import { sseOf, within } from "../src/stream/sse.ts";
import type { RunEvent, StreamMessage } from "../src/wire.ts";
import { count, isType, Lab, until } from "./support/lab.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

type Live = (sent: AsyncIterable<RunEvent>, after: number) => AsyncGenerator<RunEvent, void>;

const asSent: Live = async function* (sent) {
  yield* sent;
};

/** A line to the kernel. What the kernel sends live goes through `live`, and `log` gets the calls. */
function lineOf(live: Live = asSent, log: string[] = [], at: Lab = lab): KernelLine {
  return new KernelLine(async () => {
    const client = await at.ports.openKernel();
    const { call, follow: real } = client;
    // watches: what the kernel is asked, and in which order
    client.call = ((method, params, options) => {
      log.push(method === "run.events" ? `${method} ${JSON.stringify(params)}` : method);
      return call.call(client, method, params, options);
    }) as typeof call;
    // stands in: a connection that brings events twice or leaves some out. The kernel never sends them so, thus only their order is changed.
    client.follow = (run, after = 0, options) =>
      live(real.call(client, run, after, options), after);
    return client;
  });
}

async function eventsOf(run_id: string): Promise<readonly RunEvent[]> {
  return (await lab.at.system.call("run.events", { run_id, limit: 500 })).events;
}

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
  runId: string,
  more: { signal?: AbortSignal; limits?: { events: number; bytes: number } } = {},
) =>
  follow({
    line,
    runId,
    after: 0,
    signal: new AbortController().signal,
    pauseMs: () => 1,
    ...more,
  });

describe("the replay", () => {
  it("drops what comes twice, from the record and from the live events", async () => {
    const worker = await lab.run("run-twice");
    await worker.says(...count(5));
    const old = await eventsOf("run-twice");
    const log: string[] = [];
    const line = lineOf(async function* (sent) {
      yield* [...old.slice(3), ...old.slice(4)];
      for await (const event of sent) yield* [event, event, ...old.slice(4)];
    }, log);
    const messages = start(line, "run-twice");
    const seen: string[] = [];
    for (let at = 0; at < 6; at += 1) {
      const { value } = await messages.next();
      seen.push(value?.type === "event" ? `${value.event.run_seq}` : `${value?.type}`);
    }
    await worker.says("έξι", "seven");
    expect([...seen, ...(await readTo(messages, 7))]).toEqual([
      ...["1", "2", "3", "4", "5", "live", "6", "7"],
    ]);
    // Nothing is missing then, so nobody reads the record a second time.
    expect(log.filter((one) => one.startsWith("run.events"))).toHaveLength(1);
    line.close();
  });

  it("reads what the live events leave out from the record, and only that", async () => {
    const worker = await lab.run("run-left-out");
    await worker.says(...count(2));
    const log: string[] = [];
    const line = lineOf(async function* (sent, after) {
      if (after > 2) return yield* sent;
      const held: RunEvent[] = [];
      for await (const event of sent) {
        held.push(event);
        if (event.run_seq === 6)
          yield* held.filter(({ run_seq }) => run_seq === 3 || run_seq === 6);
      }
    }, log);
    const messages = start(line, "run-left-out");
    for (let at = 0; at < 3; at += 1) await messages.next();
    await worker.says("τρία", "four", "πέντε", "six");
    expect(await readTo(messages, 6)).toEqual(["3", "4", "5", "6"]);
    const asked = log.filter((one) => one.startsWith("run.events"));
    expect(asked.map((one) => /"after_seq":(\d+)/.exec(one)?.[1])).toEqual(["0", "3"]);
    line.close();
  });

  it("begins at a snapshot when more has gathered than there is room for", async () => {
    const worker = await lab.run("run-much");
    await worker.says("α");
    const gathered = moment();
    const line = lineOf(async function* (sent) {
      for await (const event of sent) {
        yield event;
        // Whoever asks for the next one has put this one away.
        if (event.run_seq === 20) gathered.now();
      }
    });
    const messages = start(line, "run-much", { limits: { events: 4, bytes: 1_000_000 } });
    await messages.next();
    expect((await messages.next()).value).toEqual({ type: "live", cursor: 1 });
    await worker.says(...count(19));
    await gathered.come;
    const reset = (await messages.next()).value;
    expect(reset).toMatchObject({ type: "reset", why: "overflow", cursor: 20 });
    await messages.return();
    line.close();
  });

  it("counts bytes too, and gives what comes after a reset", async () => {
    const worker = await lab.run("run-bytes");
    await worker.says(...count(3));
    const events = await eventsOf("run-bytes");
    const buffer = new LiveBuffer({ events: 100, bytes: 10 });
    const { signal } = new AbortController();
    for (const event of events) buffer.put({ kind: "event", event, bytes: 6 });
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
    const own = await Lab.open();
    try {
      const worker = await own.run("run-away");
      await worker.says("α");
      const messages = start(lineOf(asSent, [], own), "run-away");
      const seen: string[] = [];
      const read = async () => {
        for await (const { type } of messages) {
          seen.push(type);
          if (type === "live") await own.crash();
        }
      };
      await expect(read()).rejects.toMatchObject({ code: "ERR_KERNEL_NOT_RUNNING" });
      expect(seen).toEqual(["event", "live", "lost"]);
    } finally {
      await own.close();
    }
  });

  it("does not turn in circles when the record itself has a hole", async () => {
    const worker = await lab.run("run-hole");
    await worker.says(...count(9));
    lab.ledger("DELETE FROM stream_events WHERE run_id = ? AND run_seq IN (2, 3)", "run-hole");
    // The kernel sees it, and says how the run stands instead.
    const [reset] = await until(start(lineOf(), "run-hole"), isType("live"));
    expect(reset).toMatchObject({ type: "reset", why: "expired", cursor: 9 });
    const log: string[] = [];
    const line = lineOf(asSent, log);
    const client = await line.client();
    const { call } = client;
    const worse = await lab.run("run-worse");
    await worse.says(...count(9));
    // stands in: a kernel that gives the record with its hole. Ours never does, thus two events of its answer are taken away.
    client.call = (async (...given: Parameters<typeof call>) => {
      const answer = await call.call(client, ...given);
      if (given[0] !== "run.events") return answer;
      const page = answer as { events: RunEvent[] };
      return { ...page, events: page.events.filter(({ run_seq }) => run_seq === 1 || run_seq > 3) };
    }) as typeof call;
    await expect(readTo(start(line, "run-worse"), 9)).rejects.toMatchObject({
      code: "ERR_FOLLOW_RESET",
    });
    expect(log.length).toBeLessThan(20);
    line.close();
  });

  it("ends without a word when the reader has gone", async () => {
    const worker = await lab.run("run-left");
    await worker.says("α");
    const end = new AbortController();
    const line = lineOf();
    const messages = start(line, "run-left", { signal: end.signal });
    await messages.next();
    await messages.next();
    const next = messages.next();
    end.abort();
    expect(await next).toEqual({ done: true, value: undefined });
    line.close();
  });
});

describe("the text of the event stream", () => {
  it("has one line for each message, whatever is in it, and a number only where the cursor moves", async () => {
    const text = "α\nevent: ended\ndata: {}\n\nω\u2028\r";
    const worker = await lab.run("run-text");
    await worker.says(...count(6), text);
    const event = (await eventsOf("run-text")).at(-1) as RunEvent;
    const lines = sseOf({ type: "event", event }).split("\n");
    expect(lines).toHaveLength(5);
    expect(lines.slice(0, 2)).toEqual(["id: 7", "event: event"]);
    expect(lines.slice(3)).toEqual(["", ""]);
    expect((JSON.parse((lines[2] ?? "").slice(6)) as { event: RunEvent }).event.payload).toEqual({
      text,
    });
    expect(lines[2]).not.toContain("\r");
    const run = await lab.at.system.call("run.get", { run_id: "run-text" });
    expect(sseOf({ type: "reset", why: "expired", cursor: 9, run })).toMatch(/^id: 9\n/);
    for (const type of ["live", "ended"] as const)
      expect(sseOf({ type, cursor: 3 })).toBe(`event: ${type}\ndata: {"cursor":3}\n\n`);
  });

  it("waits only so long for the next message, and does not lose it", async () => {
    const late = new Promise<string>((done) => setTimeout(done, 40, "da"));
    expect(await within(late, 1)).toBeNull();
    expect(await within(late, 5_000)).toBe("da");
  });
});
