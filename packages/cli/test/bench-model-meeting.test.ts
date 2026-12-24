/** Several requests at once are measured only when they really are at once (plan Appendix J2, "Speed"). */
import type { ProviderAdapter } from "@harness/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Meeting } from "../src/bench/model/meeting.ts";

type Request = Parameters<ProviderAdapter["stream"]>[0];

/** A provider that writes down when it was asked, and answers with one event. */
function provider(asked: string[], name: string): ProviderAdapter {
  const attempt = {
    events: {
      async *[Symbol.asyncIterator]() {
        yield { type: "done" };
      },
      result: async () => name,
    },
    wire: () => ({ ended: name }),
    http: () => null,
    refused: () => null,
  };
  return {
    id: name,
    local: true,
    stream: () => {
      asked.push(name);
      return attempt;
    },
  } as unknown as ProviderAdapter;
}

const request = (signal = new AbortController().signal) => ({ signal }) as Request;
const settle = () => new Promise((done) => setImmediate(done));

afterEach(() => void vi.useRealTimers());

describe("a meeting of requests", () => {
  it("sends the first ones together, and the later ones as they come", async () => {
    const asked: string[] = [];
    const meeting = new Meeting(2);
    const [one, two] = [
      meeting.around(provider(asked, "one")),
      meeting.around(provider(asked, "two")),
    ];
    const first = one.stream(request());
    await settle();
    expect(asked).toEqual([]);
    expect(meeting.isComplete).toBe(false);
    const second = two.stream(request());
    expect(await Promise.all([first.events.result(), second.events.result()])).toEqual([
      "one",
      "two",
    ]);
    expect([...asked].sort()).toEqual(["one", "two"]);
    expect(meeting.isComplete).toBe(true);
    const kinds: string[] = [];
    for await (const { type } of first.events) kinds.push(type);
    expect(kinds).toEqual(["done"]);
    expect(first.wire()).toEqual({ ended: "one" });
    one.stream(request());
    expect(asked.slice(2)).toEqual(["one"]);
  });

  it("waits neither for ever nor after a stop, and then nobody calls it a meeting", async () => {
    const asked: string[] = [];
    const stop = new AbortController();
    const stopped = new Meeting(2);
    const left = stopped.around(provider(asked, "stopped")).stream(request(stop.signal));
    stop.abort();
    await left.events.result();
    expect(asked).toEqual(["stopped"]);
    expect(stopped.isComplete).toBe(false);

    const over = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(over.signal);
    const late = new Meeting(2);
    const alone = late.around(provider(asked, "alone")).stream(request());
    over.abort();
    await alone.events.result();
    expect(asked).toEqual(["stopped", "alone"]);
    expect(late.isComplete).toBe(false);
  });
});
