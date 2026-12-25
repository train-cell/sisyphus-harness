/** Following one run over the real kernel: nothing is missing and nothing comes twice, whatever happens (plan Appendix C "Proof"). */
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KernelLine } from "../src/sessions.ts";
import { follow } from "../src/stream/follow.ts";
import type { StreamMessage } from "../src/wire.ts";
import { count, eventsIn, from, isEvent, isType, Lab, seqsIn, until } from "./support/lab.ts";
import { Browser } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const textOf = (messages: readonly StreamMessage[]): string =>
  eventsIn(messages)
    .map(({ payload }) => (payload as { text?: string }).text ?? "")
    .join("");

/** Where a reader stands after some messages. An event that does not follow the one before it is a gap, and no reader takes it. */
function cursorAfter(messages: readonly StreamMessage[], start?: number): number {
  let cursor = start;
  for (const message of messages) {
    if (message.type === "reset") cursor = message.cursor;
    if (message.type !== "event") continue;
    const { run_seq } = message.event;
    expect(run_seq).toBe((cursor ?? run_seq - 1) + 1);
    cursor = run_seq;
  }
  return cursor ?? 0;
}

describe("a run from its beginning to its end", () => {
  it("comes in order: first what was, then a mark, then what happens, then the end", async () => {
    const worker = await lab.run("run-whole");
    await worker.says(...count(3));
    const browser = await Browser.signIn(await lab.serve());
    const messages = browser.follow("run-whole");
    const before = await until(messages, isType("live"));
    expect(seqsIn(before)).toEqual([1, 2, 3]);
    expect(before.at(-1)).toEqual({ type: "live", cursor: 3 });
    await worker.says("και ", "τώρα");
    await worker.ends();
    const after = await until(messages, isType("ended"));
    expect(textOf(after)).toBe("και τώρα");
    const last = seqsIn(after).at(-1) ?? 0;
    expect(seqsIn(after)).toEqual(from(4, last));
    expect(after.at(-1)).toEqual({ type: "ended", cursor: last });
    // Who comes after the end gets the same.
    const again = await until(browser.follow("run-whole"), isType("ended"));
    expect(eventsIn(again)).toEqual([...eventsIn(before), ...eventsIn(after)]);
  });

  it("comes whole, also with more events than the kernel holds for a reader that is behind", async () => {
    const worker = await lab.run("run-long");
    // Some at a time. Each call has ten seconds from the moment it is sent, also while it waits behind the others.
    const texts = count(1_300);
    while (texts.length > 0)
      await Promise.all(texts.splice(0, 50).map((text) => worker.says(text)));
    const browser = await Browser.signIn(await lab.serve());
    const seen = await until(browser.follow("run-long"), isType("live"));
    expect(seen.filter(isType("reset"))).toEqual([]);
    expect(seqsIn(seen)).toEqual(from(1, 1_300));
  });
});

describe("a connection that breaks", () => {
  it("goes on after the last event that arrived, also when it broke while it was catching up", async () => {
    const worker = await lab.run("run-broken");
    await worker.says(...count(400));
    const browser = await Browser.signIn(await lab.serve());
    let cursor = 0;
    let text = "";
    const seqs: number[] = [];
    // It breaks in the middle of the old events, right after them and between new ones.
    for (const stop of [57, 58, 311, 400, 403, 409]) {
      const messages = browser.follow("run-broken", cursor);
      if (stop > 400) await worker.says(...count(stop - Math.max(cursor, 400), "νέα"));
      const seen = await until(messages, isEvent(stop));
      await messages.return();
      seqs.push(...seqsIn(seen));
      text += textOf(seen);
      cursor = stop;
    }
    expect(seqs).toEqual(from(1, 409));
    const whole = await until(browser.follow("run-broken"), isEvent(409));
    expect(text).toBe(textOf(whole));
  });

  it("gives its place and its connection to the kernel back", async () => {
    const own = await Lab.open();
    try {
      await (await own.run("run-places")).says("α");
      const server = await own.serve();
      const browser = await Browser.signIn(server);
      await browser.read("/runs/run-places");
      const before = await own.clients();
      const open = [1, 2, 3].map(() => browser.follow("run-places"));
      for (const one of open) await until(one, isType("live"));
      await expect.poll(async () => [server.streams, await own.clients()]).toEqual([3, before + 3]);
      for (const one of open) await one.return();
      await expect.poll(async () => [server.streams, await own.clients()]).toEqual([0, before]);
    } finally {
      await own.close();
    }
  });

  it("refuses more streams than a page needs, and other words than the number of an event", async () => {
    await lab.run("run-many");
    const browser = await Browser.signIn(await lab.serve());
    const open = Array.from({ length: 16 }, () => browser.follow("run-many"));
    for (const one of open) await until(one, isType("live"));
    const more = await browser.get("/runs/run-many/events");
    expect([more.status, more.text]).toEqual([
      429,
      expect.stringContaining("ERR_TOO_MANY_STREAMS"),
    ]);
    for (const one of open) await one.return();
    for (const id of ["-1", "x", "1.5", "0x10", "9".repeat(16)]) {
      const answer = await browser.get("/runs/run-many/events", { "last-event-id": id });
      expect([id, answer.status]).toEqual([id, 400]);
    }
  });
});

describe("events of another run", () => {
  it("make no gap and never come along", async () => {
    const one = await lab.run("run-one");
    const other = await lab.run("run-other");
    const browser = await Browser.signIn(await lab.serve());
    const streams = [browser.follow("run-one"), browser.follow("run-other")] as const;
    for (const stream of streams) await until(stream, isType("live"));
    for (const at of from(1, 20)) {
      await one.says(`ένα ${at} `);
      await other.says(`δύο ${at} `, `και ${at} `);
    }
    const [mine, theirs] = await Promise.all([
      until(streams[0], isEvent(20)),
      until(streams[1], isEvent(40)),
    ]);
    expect(seqsIn(mine)).toEqual(from(1, 20));
    expect(seqsIn(theirs)).toEqual(from(1, 40));
    expect(new Set(eventsIn(mine).map(({ run_id }) => run_id))).toEqual(new Set(["run-one"]));
    expect(textOf(mine)).not.toMatch(/δύο|και/);
  });
});

describe("events that cannot be given any more", () => {
  it("become a reset with the run as it stands at the same event", async () => {
    const worker = await lab.run("run-gone");
    await worker.says(...count(30));
    lab.ledger("DELETE FROM stream_events WHERE run_id = ? AND run_seq <= 20", "run-gone");
    const browser = await Browser.signIn(await lab.serve());
    const messages = browser.follow("run-gone", 5);
    const [reset, live] = await until(messages, isType("live"));
    expect(reset).toMatchObject({
      type: "reset",
      why: "expired",
      cursor: 30,
      run: { run_id: "run-gone", last_seq: 30, state: "accepted" },
    });
    expect(live).toEqual({ type: "live", cursor: 30 });
    await worker.says("μετά");
    expect(seqsIn(await until(messages, isEvent(31)))).toEqual([31]);
    // Whoever is past the hole misses nothing.
    expect(seqsIn(await until(browser.follow("run-gone", 25), isType("live")))).toEqual(
      from(26, 31),
    );
  });

  it("are not taken from a cursor that this run never had", async () => {
    const worker = await lab.run("run-short");
    await worker.says("α", "β");
    const browser = await Browser.signIn(await lab.serve());
    const seen = await until(browser.follow("run-short", 5_000), isType("live"));
    expect(seen.map(({ type }) => type)).toEqual(["reset", "live"]);
    expect(seen[0]).toMatchObject({ why: "expired", cursor: 2 });
  });

  it("keep their place when only their text is gone", async () => {
    const worker = await lab.run("run-old");
    await worker.says("παλιά ", "λόγια");
    await worker.ends();
    lab.ledger(
      "UPDATE stream_events SET ts_utc = '2020-01-01T00:00:00.000Z' WHERE run_id = ?",
      "run-old",
    );
    await lab.at.system.call("ledger.prune_expired", {});
    const browser = await Browser.signIn(await lab.serve());
    const seen = await until(browser.follow("run-old"), isType("ended"));
    expect(seen.filter(isType("reset"))).toEqual([]);
    expect(
      eventsIn(seen)
        .slice(0, 2)
        .map(({ payload }) => payload),
    ).toEqual([{ pruned: true }, { pruned: true }]);
  });
});

describe("a reader that is too slow", () => {
  it("gets a reset instead of everything that it has missed, and then nothing is missing", async () => {
    const worker = await lab.run("run-slow");
    await worker.says("α");
    const gathered = Promise.withResolvers<void>();
    const line = new KernelLine(async () => {
      const client = await lab.ports.openKernel();
      const real = client.follow.bind(client);
      client.follow = async function* (...given) {
        for await (const event of real(...given)) {
          yield event;
          // Whoever asks for the next one has put this one away.
          if (event.run_seq === 201) gathered.resolve();
        }
      };
      return client;
    });
    const end = new AbortController();
    const messages = follow({
      line,
      runId: "run-slow",
      after: 0,
      signal: end.signal,
      limits: { events: 10, bytes: 1 << 20 },
    });
    expect(seqsIn(await until(messages, isType("live")))).toEqual([1]);
    await worker.says(...count(200));
    // Nobody reads meanwhile. The kernel sends them some at a time, so a reader that began now could still keep up.
    await gathered.promise;
    const seen = await until(messages, isType("reset"));
    const reset = seen.at(-1);
    expect(reset).toMatchObject({ why: "overflow", run: { run_id: "run-slow" } });
    expect(cursorAfter(seen, 1)).toBeGreaterThan(11);
    await worker.says("ω");
    // What was on its way during the reset can fill the small buffer once more. Then the last one comes as a second reset.
    const rest = await until(messages, (message) => cursorAfter([message]) >= 202);
    expect(cursorAfter(rest, cursorAfter(seen, 1))).toBe(202);
    end.abort();
    line.close();
  });

  it("holds up neither the server nor another reader when its connection takes nothing", async () => {
    const worker = await lab.run("run-stuck");
    await worker.says("α");
    const server = await lab.serve({ follow: { limits: { events: 20, bytes: 1 << 20 } } });
    const browser = await Browser.signIn(server);
    const stuck = connect(Number(new URL(server.origin).port), "127.0.0.1");
    stuck.write(
      [
        "GET /api/v1/runs/run-stuck/events HTTP/1.1",
        `Host: ${new URL(server.origin).host}`,
        `Cookie: ${browser.cookie}`,
        `X-CSRF-Token: ${browser.csrf}`,
        "\r\n",
      ].join("\r\n"),
    );
    const other = browser.follow("run-stuck");
    await until(other, isType("live"));
    const large = "ω".repeat(30_000);
    let seen = 1;
    for (const at of from(1, 200)) {
      await worker.event({ event_type: "status", payload: { phase: "note", at, large } });
      seen = seqsIn(await until(other, isEvent(at + 1))).at(-1) ?? 0;
    }
    expect(seen).toBe(201);
    let text = "";
    for await (const piece of stuck) {
      text += String(piece);
      if (text.includes('"why":"overflow"')) break;
    }
    expect(text).toContain("event: reset");
    await expect.poll(() => server.streams).toBe(1);
    await other.return();
  });
});

describe("a kernel that crashes", () => {
  it("is noticed, and the same stream goes on without a gap when it is back", async () => {
    const own = await Lab.open();
    try {
      const worker = await own.run("run-crash");
      await worker.says(...count(12));
      const server = await own.serve();
      const browser = await Browser.signIn(server);
      const messages = browser.follow("run-crash");
      expect(seqsIn(await until(messages, isType("live")))).toEqual(from(1, 12));
      await own.crash();
      expect((await until(messages, isType("lost"))).map(({ type }) => type)).toEqual(["lost"]);
      await own.start();
      const back = await until(messages, isType("live"));
      const { last_seq, state } = (
        await browser.read<{ run: { last_seq: number; state: string } }>("/runs/run-crash")
      ).run;
      const known = 12 + seqsIn(back).length;
      expect(seqsIn(back)).toEqual(from(13, known));
      expect(last_seq).toBeGreaterThanOrEqual(known);
      expect(state).not.toBe("succeeded");
      // The other calls of the session have found the new kernel too.
      expect(
        (
          await browser.post("/runs/run-crash/cancel", {
            command_id: "stop-after-crash",
            expected_revision: (
              await browser.read<{ run: { lease_epoch: number } }>("/runs/run-crash")
            ).run.lease_epoch,
          })
        ).status,
      ).toBe(200);
      const end = await until(messages, isType("ended"));
      const all = [...from(1, known), ...seqsIn(end)];
      expect(all).toEqual(from(1, all.length));
    } finally {
      await own.close();
    }
  });
});
