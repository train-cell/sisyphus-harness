/**
 * Several requests at once are measured only when they really are at once (plan Appendix J2, "Speed"). The requests go through the real
 * adapter over HTTP to a server of the test, which writes down what came to it.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { ProviderKeys } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeReplays,
  read,
  replay,
  request,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { Meeting } from "../src/bench/model/meeting.ts";
import { Meter } from "../src/bench/model/meter.ts";

afterEach(closeReplays);

const answers = (...words: string[]) =>
  replay(
    "openai",
    words.map((word) => says(text(word))),
  );

it("a measured run knows the keys of its provider, so the next one takes over there too", async () => {
  const { adapter } = await answers("ένα");
  const keys = new ProviderKeys(["work", "own"]);
  for (const around of [new Meeting(1).around, new Meter().around]) {
    expect(around({ ...adapter, keys }).keys).toBe(keys);
    expect(around(adapter)).not.toHaveProperty("keys");
  }
});

describe("a meeting of requests", () => {
  it("sends the first ones together, and the later ones as they come", async () => {
    const { adapter, server } = await answers("ένα", "δύο", "τρία");
    const { requests } = server.player;
    const meeting = new Meeting(2);
    const [one, two] = [meeting.around(adapter), meeting.around(adapter)];
    const first = one.stream(request("the first"));
    const reading = read(first);
    // Long enough for a request that does not wait for the other one.
    await sleep(300);
    expect(requests).toHaveLength(0);
    expect(meeting.isComplete).toBe(false);

    const [{ events, message }] = await Promise.all([
      reading,
      read(two.stream(request("the second"))),
    ]);
    expect(meeting.isComplete).toBe(true);
    expect(requests.map((one) => one.request.messages.at(-1)?.text).sort()).toEqual([
      "the first",
      "the second",
    ]);
    // What the run hears of its own answer is all there: the pieces, the end, the wire and the status.
    expect(events.at(-1)?.type).toBe("done");
    expect(message.content).toHaveLength(1);
    expect(first.wire()).toMatchObject({ ended: true, cutByLength: false });
    expect(first.http()?.status).toBe(200);
    expect(first.refused()).toBeNull();

    const { message: later } = await read(one.stream(request("the third")));
    expect(later.content).toEqual([{ type: "text", text: "τρία" }]);
    expect(requests).toHaveLength(3);
  });

  it("does not wait for ever, and then nobody calls it a meeting", async () => {
    const { adapter, server } = await answers("alone");
    const meeting = new Meeting(2, 200);
    const { message } = await read(meeting.around(adapter).stream(request("hello?")));
    expect(message.content).toEqual([{ type: "text", text: "alone" }]);
    expect(server.player.requests).toHaveLength(1);
    expect(meeting.isComplete).toBe(false);
  });

  it("ends with a stop of the person, and nothing is sent", async () => {
    const { adapter, server } = await answers("never");
    const stop = new AbortController();
    const meeting = new Meeting(2);
    const reading = read(meeting.around(adapter).stream(request("x", { signal: stop.signal })));
    stop.abort();
    expect((await reading).message.stopReason).toBe("aborted");
    expect(server.player.requests).toHaveLength(0);
    expect(meeting.isComplete).toBe(false);
  });
});
