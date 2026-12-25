/**
 * No stream shows a stored secret (plan §6.4, Appendix B "Redaction"), also when it was cut between two events, when a reader comes back in
 * the middle of it, and when the model stops in the middle. The kernel, its redactor and the server are the real ones. The words of the
 * model are written by the test, a piece for each event, as the runtime writes them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { kernelHome } from "../../runtime/test/support/kernel-run.ts";
import type { StreamMessage } from "../src/wire.ts";
import { eventsIn, from, isEvent, isType, Lab, seqsIn, until } from "./support/lab.ts";
import { Browser, dataOf, portOf } from "./support/web.ts";

const WORD = "korydallos-7741-amvrosia-93";
/** A beginning of seven letters says nothing yet. From the eighth on a piece of the secret is hidden. */
const TELLS = 8;

let lab: Lab;
let browser: Browser;
beforeAll(async () => {
  // The kernel is killed below, and the one after it has to know the secret as well.
  lab = Lab.in(await kernelHome({ keepsSecrets: true }));
  await lab.at.owner.call("trust.secret_set", { name: "probe", value: WORD });
  browser = await Browser.signIn(await lab.serve());
}, 60_000);
afterAll(() => lab.close());

const isPiece = (message: StreamMessage): boolean =>
  message.type === "event" && message.event.event_type === "token_delta";
/** The words of the model as this reader sees them, one after the other. */
const wordsIn = (messages: readonly StreamMessage[]): string =>
  eventsIn(messages)
    .filter(({ event_type }) => event_type === "token_delta")
    .map(({ payload }) => String((payload as { text?: string }).text))
    .join("");
/** The parts of the secret that a text shows, each long enough to say something. */
const partsIn = (text: string): string[] =>
  Array.from({ length: WORD.length - TELLS + 1 }, (_, at) => WORD.slice(at, at + TELLS)).filter(
    (part) => text.includes(part),
  );
const cut = (text: string, length: number): string[] =>
  Array.from({ length: Math.ceil(text.length / length) }, (_, at) =>
    text.slice(at * length, (at + 1) * length),
  );
async function drained(runId: string, after: number, last: number): Promise<StreamMessage[]> {
  const stream = browser.follow(runId, after);
  const seen = await until(stream, isEvent(last));
  await stream.return(undefined);
  return seen;
}

describe("the words of a model", () => {
  const whole = `Το κλειδί είναι ${WORD}, και ${WORD}. Τέλος`;
  it.each([1, 2, 5, 9, 20, 64])(
    "in pieces of %i letters are the text that the kernel shows of the whole, each event once",
    async (length) => {
      const id = `run-cut-${length}`;
      const worker = await lab.run(id);
      const pieces = cut(whole, length);
      await worker.says(...pieces);
      const { text } = await lab.at.system.call("trust.redact", { text: whole });
      expect(text).not.toContain(WORD);
      const seen = await drained(id, 0, pieces.length);
      expect(seqsIn(seen)).toEqual(from(1, pieces.length));
      expect(wordsIn(seen)).toBe(text);
    },
  );

  it("say nothing of it to a reader who comes back in the middle, wherever that is", async () => {
    const worker = await lab.run("run-back");
    const pieces = cut(whole, 3);
    await worker.says(...pieces);
    for (const after of from(0, pieces.length - 1)) {
      const seen = await drained("run-back", after, pieces.length);
      expect(seqsIn(seen)).toEqual(from(after + 1, pieces.length));
      expect(partsIn(wordsIn(seen)), `after ${after}`).toEqual([]);
    }
  }, 60_000);

  it("say nothing of it while they come, and every event comes, also when the model stops in the middle", async () => {
    const worker = await lab.run("run-live");
    const stream = browser.follow("run-live");
    await until(stream, isType("live"));
    const [first, second, third] = [WORD.slice(0, 5), WORD.slice(5, 15), WORD.slice(15)];
    const seen: StreamMessage[] = [];
    // Each piece ends in the middle, and the model goes on only when the reader has the event.
    for (const [at, piece] of [`πριν ${first}`, second, third, " μετά"].entries()) {
      await worker.says(piece);
      const began = performance.now();
      seen.push(...(await until(stream, isEvent(at + 1))));
      expect(performance.now() - began).toBeLessThan(5_000);
    }
    await stream.return(undefined);
    expect(seqsIn(seen)).toEqual([1, 2, 3, 4]);
    const words = wordsIn(seen);
    expect(partsIn(words), words).toEqual([]);
    expect(words).toMatch(/^πριν .*μετά$/);
  }, 60_000);

  it("say nothing of it after a reset, which leaves out the first half", async () => {
    const worker = await lab.run("run-reset");
    await worker.says("α ", WORD.slice(0, 12));
    // Nobody has seen an event 900, so the stream begins again at the last one.
    const stream = browser.follow("run-reset", 900);
    const start = await until(stream, isType("live"));
    expect(start.find(isType("reset"))).toMatchObject({ cursor: 2 });
    await worker.says(WORD.slice(12), " τέλος");
    const seen = await until(stream, isEvent(4));
    await stream.return(undefined);
    expect(partsIn(wordsIn(seen)), wordsIn(seen)).toEqual([]);
    expect(wordsIn(seen)).toMatch(/τέλος$/);
  }, 60_000);

  it("say nothing of it over a WebSocket either", async () => {
    const worker = await lab.run("run-socket");
    const pieces = cut(whole, 7);
    await worker.says(...pieces);
    const { ticket } = dataOf<{ ticket: string }>(await browser.post("/auth/ws-ticket"));
    const { server } = browser;
    const socket = new WebSocket(
      `ws://127.0.0.1:${portOf(server)}/ws/v1/stream`,
      ["stream.v1", `ticket.${ticket}`],
      { headers: { origin: server.origin } },
    );
    const heard: StreamMessage[] = [];
    socket.on("message", (bytes) => heard.push(JSON.parse(String(bytes)) as StreamMessage));
    socket.once("open", () =>
      socket.send(JSON.stringify({ type: "follow", run_id: "run-socket", after: 0 })),
    );
    await expect.poll(() => heard.filter(isPiece).length).toBe(pieces.length);
    socket.close();
    const { text } = await lab.at.system.call("trust.redact", { text: whole });
    expect(wordsIn(heard)).toBe(text);
  });
});

describe("the other events", () => {
  it("lose the secret wherever it stands, and keep everything else", async () => {
    const worker = await lab.run("run-others");
    const payload = { text: `λέει "${WORD}"\n`, [WORD]: { deep: [WORD, 1, null, "μένει"] } };
    await worker.event({ event_type: "status", payload });
    await worker.says("Έτοιμο.");
    const seen = eventsIn(await drained("run-others", 0, 2));
    const { events } = await lab.at.system.call("run.events", { run_id: "run-others", limit: 5 });
    expect(JSON.stringify(seen)).not.toContain(WORD);
    const [first] = events;
    expect(seen).toEqual([
      { ...first, payload: { text: 'λέει "***"\n', "***": { deep: ["***", 1, null, "μένει"] } } },
      events[1],
    ]);
  });

  it("thousands of them come in their order and are not held up", async () => {
    const worker = await lab.run("run-many");
    const pieces = Array.from({ length: 3_000 }, (_, at) => `λέξη ${at} `);
    await worker.says(...pieces);
    const began = performance.now();
    const seen = await drained("run-many", 0, pieces.length);
    expect(performance.now() - began).toBeLessThan(10_000);
    expect(seqsIn(seen)).toEqual(from(1, pieces.length));
    expect(wordsIn(seen)).toBe(pieces.join(""));
  }, 120_000);

  it("a kernel that has gone in between shows nothing that nobody has looked at", async () => {
    const worker = await lab.run("run-crash");
    await worker.says(`α ${WORD.slice(0, 10)}`);
    const stream = browser.follow("run-crash");
    const seen = await until(stream, isType("live"));
    await lab.crash();
    await lab.start();
    const again = await lab.at.system.call("run.get", { run_id: "run-crash" });
    await lab.at.system.call("ledger.append_stream_event", {
      ...{ run_id: "run-crash", lease_epoch: again.lease_epoch, text: `${WORD.slice(10)} ω` },
    });
    seen.push(...(await until(stream, isEvent(2))));
    await stream.return(undefined);
    expect(seqsIn(seen)).toEqual([1, 2]);
    expect(partsIn(wordsIn(seen)), wordsIn(seen)).toEqual([]);
    expect(wordsIn(seen)).toMatch(/ω$/);
  }, 60_000);
});
