/**
 * A channel that runs on this machine, as the stand-in for the outside (plan §0 rule 5, §13). It speaks plain HTTP on 127.0.0.1, the
 * way the mock transport asks it. stands in: the servers of a real channel, which may not be reached from a test. Its behavior is
 * a script that the test writes, one outcome for each send, so that a loss, a silence, a refusal or a slow answer happens on
 * purpose and in the order the test wants.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * `ok` arrives and answers; `lost` never arrives; `answer-lost` arrives and gives no answer; `refused`; `down` answers 503; `slow:<ms>`
 * arrives and answers late; `late` gives no answer and arrives only when the test calls `arriveLate`.
 */
export type SendOutcome =
  "ok" | "lost" | "answer-lost" | "refused" | "down" | "late" | `slow:${number}`;

/**
 * What a sound does: `ok` arrives and answers; `lost` never arrives and gives no answer; `answer-lost` arrives and gives no answer;
 * `hang` neither arrives nor answers, until the channel closes (a sound in flight when the gateway is killed).
 */
export type SoundOutcome = "ok" | "lost" | "answer-lost" | "hang";

export interface Delivery {
  readonly key: string;
  readonly chat_id: string;
  readonly text: string;
}

export interface Sound {
  readonly key: string;
  readonly chat_id: string;
  readonly mimetype: string;
  readonly bytes: Uint8Array;
}

export interface SentPicture {
  readonly key: string;
  readonly chat_id: string;
  readonly mimetype: string;
  readonly caption: string;
  readonly bytes: Uint8Array;
}

export interface FakeChannel {
  readonly url: string;
  /** The next sends get these outcomes, in order. A send after the list is `ok`. */
  script(outcomes: readonly SendOutcome[]): void;
  /** What was `late` arrives now. Says how many these are: none, while the send is still on its way here. */
  arriveLate(): number;
  /** Lookups say `unknown` (cannot tell) when true. Otherwise they tell. */
  cannotTell(on: boolean): void;
  /** The next lookup looks, then waits for this work, and then answers what it had seen. */
  holdNextLookup(work: () => Promise<void>): void;
  /** Every part that arrived, in order of arrival. */
  arrived(): readonly Delivery[];
  /** Every sound that arrived, in order: its key, its chat, its form and its bytes. */
  sounds(): readonly Sound[];
  /** Every picture that arrived, in order. */
  pictures(): readonly SentPicture[];
  /** What the next picture does: it arrives and the answer is lost, or it is refused. */
  nextPicture(outcome: "answer-lost" | "refused"): void;
  /** Sounds are refused (the channel says `refused` to each one) when true. Text is not affected. */
  refuseSounds(on: boolean): void;
  /** The next sends of sound get these outcomes, in order. A sound after the list is `ok`. */
  soundScript(outcomes: readonly SoundOutcome[]): void;
  /** How many sound requests have come, whatever their outcome. */
  soundsSeen(): number;
  /** How many times a key arrived. More than one means a second copy. */
  countOf(key: string): number;
  /** An inbound message from the channel, as the owner sends it. */
  push(message: Record<string, unknown>): number;
  /** The bytes of a voice note, by its reference: what the channel's `/media` route gives back. */
  media(ref: string, bytes: Uint8Array): void;
  /** The next inbound polls answer 503. */
  failNextPolls(count: number): void;
  /** The next inbound poll hands over what it has in reverse order. */
  reverseNextPoll(): void;
  close(): Promise<void>;
}

/** stands in: the servers of a real channel, which no test may reach. */
export async function startFakeChannel(): Promise<FakeChannel> {
  const arrivals: Delivery[] = [];
  const sounds: Sound[] = [];
  const pictures: SentPicture[] = [];
  let pictureOutcome: "ok" | "answer-lost" | "refused" = "ok";
  const mediaByRef = new Map<string, Uint8Array>();
  let refusingSounds = false;
  const soundOutcomes: SoundOutcome[] = [];
  const heldSounds: ServerResponse[] = [];
  let soundRequests = 0;
  const outcomes: SendOutcome[] = [];
  const late: Delivery[] = [];
  const inbound: Array<{ seq: number; message: Record<string, unknown> }> = [];
  let unknown = false;
  let hold: (() => Promise<void>) | null = null;
  let failing = 0;
  let reverse = false;
  let seq = 0;

  // A bug in the stand-in is not turned into an answer: the rejection stays visible and fails the test.
  const server: Server = createServer((request, response) => {
    void handle(request, response);
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "POST" && url.pathname === "/send") {
      const body = JSON.parse(await readBody(request)) as {
        key: string;
        chat_id: string;
        text: string;
      };
      // A real account keeps one message for one ID: a second message with an ID that it has is refused, text and sound alike.
      if (
        arrivals.some((item) => item.key === body.key) ||
        sounds.some((item) => item.key === body.key)
      )
        return reply(response, 409, { result: "refused", error: "this ID is taken" });
      const outcome = outcomes.shift() ?? "ok";
      const arrives = (): void => {
        arrivals.push({ key: body.key, chat_id: body.chat_id, text: body.text });
      };
      if (outcome === "lost") {
        request.socket.destroy();
        return;
      }
      if (outcome === "late") {
        late.push({ key: body.key, chat_id: body.chat_id, text: body.text });
        request.socket.destroy();
        return;
      }
      if (outcome === "down") return reply(response, 503, { error: "down" });
      if (outcome === "refused") return reply(response, 200, { result: "refused" });
      arrives();
      if (outcome === "answer-lost") {
        request.socket.destroy();
        return;
      }
      if (outcome.startsWith("slow:")) {
        const ms = Number(outcome.slice("slow:".length));
        setTimeout(() => reply(response, 200, { result: "delivered" }), ms).unref();
        return;
      }
      return reply(response, 200, { result: "delivered" });
    }
    if (request.method === "POST" && url.pathname === "/sound") {
      const body = JSON.parse(await readBody(request)) as {
        key: string;
        chat_id: string;
        mimetype: string;
        audio_base64: string;
      };
      soundRequests += 1;
      // A refused sound is the channel's word `refused`, as for a text: nothing was sent, so the text may go in its place.
      if (refusingSounds) return reply(response, 200, { result: "refused" });
      if (
        arrivals.some((item) => item.key === body.key) ||
        sounds.some((item) => item.key === body.key)
      )
        return reply(response, 409, { result: "refused", error: "this ID is taken" });
      const soundOutcome = soundOutcomes.shift() ?? "ok";
      if (soundOutcome === "hang") {
        heldSounds.push(response);
        return;
      }
      if (soundOutcome === "lost") {
        request.socket.destroy();
        return;
      }
      sounds.push({
        key: body.key,
        chat_id: body.chat_id,
        mimetype: body.mimetype,
        bytes: new Uint8Array(Buffer.from(body.audio_base64, "base64")),
      });
      if (soundOutcome === "answer-lost") {
        request.socket.destroy();
        return;
      }
      return reply(response, 200, { result: "delivered" });
    }
    if (request.method === "POST" && url.pathname === "/picture") {
      const { image_base64, key, chat_id, mimetype, caption } = JSON.parse(
        await readBody(request),
      ) as Omit<SentPicture, "bytes"> & { image_base64: string };
      const outcome = pictureOutcome;
      pictureOutcome = "ok";
      if (outcome === "refused" || pictures.some((item) => item.key === key))
        return reply(response, 200, { result: "refused" });
      const bytes = new Uint8Array(Buffer.from(image_base64, "base64"));
      pictures.push({ key, chat_id, mimetype, caption, bytes });
      if (outcome === "answer-lost") {
        request.socket.destroy();
        return;
      }
      return reply(response, 200, { result: "delivered" });
    }
    if (request.method === "GET" && url.pathname === "/media") {
      const bytes = mediaByRef.get(url.searchParams.get("ref") ?? "");
      if (bytes === undefined) return reply(response, 404, { error: "no such media" });
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.from(bytes));
      return;
    }
    if (request.method === "GET" && url.pathname === "/lookup") {
      const key = url.searchParams.get("key") ?? "";
      if (unknown) return reply(response, 200, { state: "unknown" });
      const here =
        arrivals.some((item) => item.key === key) ||
        sounds.some((item) => item.key === key) ||
        pictures.some((item) => item.key === key);
      const work = hold;
      hold = null;
      await work?.();
      return reply(response, 200, { state: here ? "present" : "absent" });
    }
    if (request.method === "GET" && url.pathname === "/inbound") {
      if (failing > 0) {
        failing -= 1;
        return reply(response, 503, { error: "down" });
      }
      const after = Number(url.searchParams.get("after") ?? "0");
      const found = inbound.filter((item) => item.seq > after);
      if (reverse) {
        reverse = false;
        found.reverse();
      }
      return reply(response, 200, { messages: found });
    }
    if (request.method === "GET" && url.pathname === "/arrived")
      return reply(response, 200, { count: arrivals.length });
    return reply(response, 404, { error: "no such route" });
  }

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    script(list) {
      outcomes.push(...list);
    },
    arriveLate() {
      const now = late.splice(0);
      arrivals.push(...now);
      return now.length;
    },
    holdNextLookup(work) {
      hold = work;
    },
    cannotTell(on) {
      unknown = on;
    },
    arrived() {
      return arrivals.map((item) => ({ ...item }));
    },
    sounds() {
      return sounds.map((item) => ({ ...item }));
    },
    pictures() {
      return pictures.map((item) => ({ ...item }));
    },
    nextPicture(outcome) {
      pictureOutcome = outcome;
    },
    refuseSounds(on) {
      refusingSounds = on;
    },
    soundScript(outcomes) {
      soundOutcomes.push(...outcomes);
    },
    soundsSeen() {
      return soundRequests;
    },
    countOf(key) {
      return arrivals.filter((item) => item.key === key).length;
    },
    media(ref, bytes) {
      mediaByRef.set(ref, bytes);
    },
    push(message) {
      seq += 1;
      inbound.push({ seq, message });
      return seq;
    },
    failNextPolls(count) {
      failing = count;
    },
    reverseNextPoll() {
      reverse = true;
    },
    close() {
      return new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    const pieces: Buffer[] = [];
    request.on("data", (piece: Buffer) => pieces.push(piece));
    request.on("end", () => done(Buffer.concat(pieces).toString("utf8")));
    request.on("error", fail);
  });
}
