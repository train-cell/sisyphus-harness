/** Agents with one prefix pay for it once, and a local server gets one request at a time (plan 7.3). */
import { describe, expect, it } from "vitest";
import { type Started, StartGate } from "../../src/prefix/start-gate.ts";

const settled = () => new Promise((done) => setImmediate(done));

/** Starts a request and says when it goes. */
function request(
  gate: StartGate,
  prefix: string,
  log: string[],
  name: string,
  signal?: AbortSignal,
) {
  const started = gate.start(prefix, signal).then((given) => {
    log.push(name);
    return given;
  });
  started.catch(() => log.push(`${name} gave up`));
  return started;
}

describe("the gate", () => {
  it("lets the first of one prefix go alone, and the others when it has its first words", async () => {
    const gate = new StartGate({ width: 4 });
    const log: string[] = [];
    const first = request(gate, "p", log, "one");
    const second = request(gate, "p", log, "two");
    const third = request(gate, "p", log, "three");
    request(gate, "other", log, "other");
    await settled();
    expect(log).toEqual(["one", "other"]);
    (await first).warmed();
    await Promise.all([second, third]);
    expect(log).toEqual(["one", "other", "two", "three"]);
    request(gate, "p", log, "later");
    await settled();
    // The width holds also for a warm prefix.
    expect(log).toHaveLength(4);
    (await first).done();
    await settled();
    expect(log.at(-1)).toBe("later");
  });

  it("makes the next one the first when the first failed before its first word", async () => {
    const gate = new StartGate({ width: 3 });
    const log: string[] = [];
    const first = await request(gate, "p", log, "one");
    const second = request(gate, "p", log, "two");
    request(gate, "p", log, "three");
    first.done();
    first.done();
    await second;
    await settled();
    expect(log).toEqual(["one", "two"]);
  });

  it("gives a local server one request at a time, in order", async () => {
    const gate = new StartGate();
    const log: string[] = [];
    let running = 0;
    let most = 0;
    const work = async (name: string) => {
      const started: Started = await request(gate, "p", log, name);
      running += 1;
      most = Math.max(most, running);
      started.warmed();
      await settled();
      running -= 1;
      started.done();
    };
    await Promise.all(["a", "b", "c", "d"].map(work));
    expect(most).toBe(1);
    expect(log).toEqual(["a", "b", "c", "d"]);
    expect(() => new StartGate({ width: 0 })).toThrow(RangeError);
  });

  it("forgets a request that was cancelled while it waited", async () => {
    const gate = new StartGate();
    const log: string[] = [];
    const first = await request(gate, "p", log, "one");
    const cancel = new AbortController();
    const second = request(gate, "p", log, "two", cancel.signal);
    const third = request(gate, "p", log, "three");
    cancel.abort(new Error("stop"));
    await expect(second).rejects.toThrow("stop");
    first.done();
    await third;
    expect(log).toEqual(["one", "two gave up", "three"]);
  });
});
