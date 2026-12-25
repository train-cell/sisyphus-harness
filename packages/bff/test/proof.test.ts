/**
 * The proof of the stream (plan Appendix C "Proof", §18 G:M7#3, H14 P6). The kernel and the server are real processes; the kernel is
 * killed and started again in the middle. A reader that breaks off, follows, reconnects and is too slow converges on the record of
 * the kernel through every break, and nothing that it does decides or stops anything.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { WebServer } from "../src/server.ts";
import type { OpenApprovals, RunView, StreamMessage } from "../src/wire.ts";
import { count, eventsIn, from, isType, Lab, seqsIn, until } from "./support/lab.ts";
import { Browser, dataOf, portOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

/** One WebSocket with a ticket, the messages it has heard, and what it says. */
async function openSocket(who: Browser, at: WebServer) {
  const { ticket } = dataOf<{ ticket: string }>(await who.post("/auth/ws-ticket"));
  const socket = new WebSocket(
    `ws://127.0.0.1:${portOf(at)}/ws/v1/stream`,
    ["stream.v1", `ticket.${ticket}`],
    {
      headers: { origin: at.origin },
    },
  );
  const heard: Record<string, unknown>[] = [];
  socket.on("message", (bytes) => heard.push(JSON.parse(String(bytes)) as Record<string, unknown>));
  await new Promise((done, fail) => {
    socket.once("open", done);
    socket.once("error", fail);
  });
  return { socket, heard, say: (request: unknown) => socket.send(JSON.stringify(request)) };
}

/** What a stream has said up to its live mark, and then the stream is closed, as a page closes it when it leaves. */
async function drain(
  stream: AsyncGenerator<StreamMessage, void, undefined>,
  isLast: (message: StreamMessage) => boolean,
) {
  const got = await until(stream, isLast);
  await stream.return(undefined);
  return got;
}

describe("Proof", () => {
  it("converges on the record through every break, and decides and stops nothing", async () => {
    const one = await lab.run("run-proof-1");
    const two = await lab.run("run-proof-2");
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const question = await lab.question("run-proof-1", "printf 'x' > note.txt");
    await one.says("α", "β");

    // 1. A reader breaks off during its replay. What it had seen is kept, and it leaves at once.
    const first = browser.follow("run-proof-1", 0);
    const early = seqsIn(await until(first, isType("live")));
    expect(early).toEqual([1, 2]);
    await first.return(undefined);

    // 2. Meanwhile the other run writes. One socket follows both runs, and the other run's event comes at once.
    await two.says("γ");
    const { socket, heard, say } = await openSocket(browser, server);
    say({ type: "follow", run_id: "run-proof-1", after: 2 });
    say({ type: "follow", run_id: "run-proof-2", after: 0 });
    await expect
      .poll(
        () =>
          heard.filter(({ type, run_id }) => type === "event" && run_id === "run-proof-2").length,
      )
      .toBe(1);

    // 3. The reader that broke off comes back from its cursor: the event it missed comes once, and nothing comes twice.
    await one.says("δ");
    const back = browser.follow("run-proof-1", 2);
    const again = seqsIn(await until(back, isType("live")));
    expect(again).toEqual([3]);
    await back.return(undefined);

    // 4. SSE and the socket carry one contract: the same event is the same message in both.
    const sse = eventsIn(await drain(browser.follow("run-proof-2", 0), isType("live")));
    const wsEvent = heard.find(
      (message) => message.type === "event" && message.run_id === "run-proof-2",
    );
    expect(wsEvent).toMatchObject({ type: "event", run_id: "run-proof-2", event: sse[0] });

    // 5. An acknowledgement on the socket decides nothing: the question is still open after it.
    say({ type: "ack", run_id: "run-proof-1", seq: 3 });
    const open = await browser.read<OpenApprovals>("/approvals");
    expect(open.questions.map(({ approval_id }) => approval_id)).toContain(question.approval_id);
    socket.close();
    await expect.poll(() => server.streams, { timeout: 5_000 }).toBe(0);

    // 6. A reader that does not read is too slow: the server gives it a reset, and then everything after the reset, once.
    const tight = await lab.serve({
      follow: { limits: { events: 10, bytes: 1 << 20 }, pauseMs: () => 50 },
    });
    const tightBrowser = await Browser.signIn(tight);
    const three = await lab.run("run-proof-3");
    await three.says("ζ");
    const slow = tightBrowser.follow("run-proof-3", 0);
    expect(seqsIn(await until(slow, isType("live")))).toEqual([1]);
    // A reader that takes nothing fills the buffer of the server, as the follow tests show: two hundred events are enough for it.
    await three.says(...count(200));
    const rest = await until(
      slow,
      (message) => message.type === "event" && message.event.run_seq >= 201,
    );
    // What came before the reset is in order and has no gap. The reset may drop frames in the middle; after it, every event comes once.
    const at = rest.findIndex(isType("reset"));
    expect(at).toBeGreaterThan(0);
    const before = seqsIn(rest.slice(0, at));
    const after = seqsIn(rest.slice(at + 1));
    expect(before).toEqual(from(2, 2 + before.length - 1));
    expect(after.at(-1)).toBe(201);
    expect(after).toEqual(from(after[0] ?? 0, 201));
    expect(after[0] ?? 0).toBeGreaterThan(before.at(-1) ?? 0);
    await slow.return(undefined);

    // 7. Leaving the streams stops nothing: the run that was followed is still going, and it still takes what is written to it.
    expect((await browser.read<RunView>("/runs/run-proof-2")).run.state).not.toBe("cancelled");
    await two.says("η");
    // Run two has two events in all: its first, and the one written just now.
    expect(seqsIn(await drain(browser.follow("run-proof-2", 0), isType("live")))).toEqual(
      from(1, 2),
    );

    // 8. The kernel is killed and started again. A reader reconnects from its cursor and loses nothing: the record of the run is whole.
    await lab.crash();
    await lab.start();
    const record = (await browser.read<RunView>("/runs/run-proof-3")).run;
    expect(record.last_seq).toBe(201);
    const replay = seqsIn(await drain(browser.follow("run-proof-3", 0), isType("live")));
    expect(replay).toEqual(from(1, 201));
    const resumed = seqsIn(await drain(browser.follow("run-proof-3", 201), isType("live")));
    expect(resumed).toEqual([]);
  });
});
