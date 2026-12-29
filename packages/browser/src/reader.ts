/**
 * One page without a browser (plan §7.2 "Web"): its words, or what a search service of the person has found. It goes through the same door as
 * Chromium, so there is one way out, one judgement of an address and one record of what was refused. No program of a page runs, nothing that
 * a page names is loaded, and no cookie, no address of the page before and no word about the person goes along.
 */
import { type IncomingMessage, request as overHttp, type RequestOptions } from "node:http";
import { request as overHttps } from "node:https";
import { isIP } from "node:net";
import type { Duplex, Readable } from "node:stream";
import { connect as overTls } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { Door, type DoorOptions, MARK, placeOf, type Refusal } from "./door.ts";
import { type Allowed, decide, hostOf } from "./policy.ts";

const MOST_BYTES = 4 << 20;
const MOST_HOPS = 5;
const LONGEST_MS = 40_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export type ReaderProblem = "refused" | "gone" | "late" | "cancelled" | "status" | "kind";

export class ReaderError extends Error {
  readonly problem: ReaderProblem;

  constructor(problem: ReaderProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** What came, before anybody has read it. */
export interface Fetched {
  readonly url: string;
  readonly mime: string;
  readonly body: Buffer;
  /** The word of the server about the letters, or null. */
  readonly charset: string | null;
  /** There was more than one page may bring. */
  readonly isCut: boolean;
}

/** The page has moved to a host that nobody has allowed. */
export interface Moved {
  readonly movedTo: string;
}

export interface ReaderOptions {
  readonly allowed: Allowed;
  readonly mayReach: (target: string) => boolean;
  /** How the program calls itself. */
  readonly name: string;
  readonly resolve?: DoorOptions["resolve"];
  readonly limits?: DoorOptions["limits"];
  /** The certificates that count in the place of those of the program, for a server or a network of the person. */
  readonly ca?: string | readonly string[];
  readonly proxy?: DoorOptions["proxy"];
  readonly longestMs?: number;
  readonly mostBytes?: number;
}

export interface Question {
  /** With it the request is a POST, and these words do not stand in an address. */
  readonly form?: Readonly<Record<string, string>>;
  readonly accept?: string;
}

const PAGE = "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1";

export class PageReader {
  readonly #options: ReaderOptions;
  readonly #refused: Refusal[] = [];
  #door: Promise<Door> | null = null;

  constructor(options: ReaderOptions) {
    this.#options = options;
  }

  async close(): Promise<void> {
    const door = this.#door;
    this.#door = null;
    await (await door)?.close();
  }

  /** Follows a page that has moved, as long as somebody has allowed the host. A form is never sent on. */
  async fetch(
    address: string,
    signal: AbortSignal,
    { form, accept = PAGE }: Question = {},
  ): Promise<Fetched | Moved> {
    const { longestMs = LONGEST_MS, mayReach, allowed } = this.#options;
    const late = AbortSignal.timeout(longestMs);
    const end = AbortSignal.any([signal, late]);
    let url = address;
    try {
      for (let hop = 0; hop <= MOST_HOPS; hop += 1) {
        const answer = decide(url, allowed);
        if (!answer.allowed)
          throw new ReaderError("refused", hop === 0 ? answer.reason : ofMoved(url, answer.reason));
        const at = new URL(url);
        const target = placeOf(at)?.target;
        if (target === undefined) throw new ReaderError("refused", "the address names no host");
        // The first one is refused by the door, with its reason. A later one is for the person to allow.
        if (hop > 0 && !mayReach(target)) return { movedTo: at.href };
        const response = await this.#ask(at, end, form, accept);
        const status = response.statusCode ?? 0;
        const next = response.headers.location;
        if (!REDIRECTS.has(status) || next === undefined) return await this.#taken(response, at);
        response.destroy();
        if (form !== undefined || !URL.canParse(next, at.href))
          throw new ReaderError("status", `${target} sends on to another place (${status})`);
        url = new URL(next, at.href).href;
      }
      throw new ReaderError("status", `the page has moved more than ${MOST_HOPS} times`);
    } catch (error) {
      if (signal.aborted) throw new ReaderError("cancelled", "it was stopped");
      if (late.aborted)
        throw new ReaderError("late", `no whole answer came in ${longestMs / 1_000} seconds`);
      if (error instanceof ReaderError) throw error;
      const { code, message } = error as NodeJS.ErrnoException;
      throw new ReaderError("gone", `the connection ended: ${code ?? message}`);
    }
  }

  #opened(): Promise<Door> {
    const { allowed, mayReach, resolve, limits, proxy } = this.#options;
    this.#door ??= Door.open({
      ...{ allowed, mayReach },
      ...(resolve === undefined ? {} : { resolve }),
      ...(limits === undefined ? {} : { limits }),
      ...(proxy === undefined ? {} : { proxy }),
      refused: (refusal) => this.#refused.push(refusal),
    });
    return this.#door;
  }

  async #ask(
    url: URL,
    signal: AbortSignal,
    form: Question["form"],
    accept: string,
  ): Promise<IncomingMessage> {
    const door = await this.#opened();
    const word = Buffer.from(`${door.username}:${door.password}`).toString("base64");
    const forDoor = { "proxy-authorization": `Basic ${word}` };
    const body = form === undefined ? null : new URLSearchParams(form).toString();
    const about = {
      host: url.host,
      "user-agent": this.#options.name,
      accept,
      "accept-encoding": "gzip, br",
      connection: "close",
      ...(body === null
        ? {}
        : {
            "content-type": "application/x-www-form-urlencoded",
            "content-length": Buffer.byteLength(body),
          }),
    };
    const method = body === null ? "GET" : "POST";
    const place = { host: "127.0.0.1", port: door.port, agent: false as const, signal };
    if (url.protocol === "http:") {
      const asked = { ...place, method, path: url.href, headers: { ...about, ...forDoor } };
      const response = await answered(overHttp, asked, body);
      // The name of the mark is known to every site, and its word to nobody but the door.
      this.#mustBeOfTheSite(response, response.headers[MARK] === door.mark, url);
      return response;
    }
    const target = placeOf(url)?.target ?? "";
    const socket = await this.#tunnel(target, { ...place, headers: forDoor }, url);
    const { ca } = this.#options;
    const secure = overTls({
      // The certificate has to be for this host. Without a word about it Node takes the other end of `socket`, and that is the door.
      ...{ socket, host: hostOf(url) },
      ...(/^[\d.]+$|:/.test(url.hostname) ? {} : { servername: url.hostname.replace(/\.$/, "") }),
      ...(ca === undefined ? {} : { ca: typeof ca === "string" ? ca : [...ca] }),
      ALPNProtocols: ["http/1.1"],
    });
    const headers = about;
    const path = `${url.pathname}${url.search}`;
    // No word about an agent here: with one of its own Node opens a connection by itself, past the door, and never uses this one.
    const wish = { method, path, headers, host: url.hostname, signal };
    return answered(overHttps, { ...wish, createConnection: () => secure }, body);
  }

  /** A line through the door to a host of https. Of what goes through it the door sees nothing. */
  async #tunnel(target: string, place: RequestOptions, url: URL): Promise<Duplex> {
    const asking = overHttp({ ...place, method: "CONNECT", path: target });
    return new Promise((done, fail) => {
      asking.once("error", fail);
      // The door answers without a tunnel only when there is none.
      asking.once("response", (response) => {
        response.resume();
        try {
          this.#mustBeOfTheSite(response, true, url);
        } catch (error) {
          fail(error);
        }
      });
      asking.once("connect", (response, socket) => {
        if (response.statusCode === 200) return done(socket);
        socket.destroy();
        try {
          this.#mustBeOfTheSite(response, true, url);
        } catch (error) {
          fail(error);
        }
      });
      asking.end();
    });
  }

  /** The door answers with a number of its own when it has refused or when nobody is there. */
  #mustBeOfTheSite(response: IncomingMessage, isFromDoor: boolean, url: URL): void {
    if (!isFromDoor) return;
    response.resume();
    if (response.statusCode === 403) {
      // Two pages can be asked for at once, and each has a reason of its own.
      const target = placeOf(url)?.target;
      const why = this.#refused.findLast((refusal) => refusal.target === target)?.reason;
      throw new ReaderError("refused", why ?? "the door has refused it");
    }
    throw new ReaderError("gone", `nobody answers at ${url.host}`);
  }

  async #taken(response: IncomingMessage, url: URL): Promise<Fetched> {
    const status = response.statusCode ?? 0;
    const [mime = "", ...more] = (response.headers["content-type"] ?? "")
      .split(";")
      .map((part) => part.trim());
    if (status < 200 || status > 299) {
      response.destroy();
      throw new ReaderError("status", `${url.host} answers with ${status}`);
    }
    const { mostBytes = MOST_BYTES } = this.#options;
    const pieces: Buffer[] = [];
    let size = 0;
    let isCut = false;
    // The limit holds for what comes out, so a small answer that unpacks to a huge one ends here too.
    for await (const piece of unpacked(response) as AsyncIterable<Buffer>) {
      pieces.push(piece.subarray(0, mostBytes - size));
      size += piece.length;
      if (size <= mostBytes) continue;
      isCut = true;
      break;
    }
    response.destroy();
    const charset = more
      .map((part) => /^charset="?([\w.:-]{1,40})"?$/i.exec(part)?.[1])
      .find(Boolean);
    return {
      ...{ url: url.href, mime: mime.toLowerCase(), body: Buffer.concat(pieces) },
      ...{ charset: charset ?? null, isCut },
    };
  }
}

/**
 * Why nobody follows a page there. The site has written that address itself, and a name in it would stand in our reason as a word of ours, outside
 * of the frame of foreign text. So the reason is given only when it has none.
 */
function ofMoved(address: string, reason: string): string {
  const url = new URL(address);
  const isPage = url.protocol === "http:" || url.protocol === "https:";
  return url.protocol === "file:" || (isPage && isIP(hostOf(url)) !== 0)
    ? `the page has moved, and ${reason}`
    : "the page has moved to an address that no page may reach";
}

function answered(
  ask: typeof overHttp,
  options: RequestOptions,
  body: string | null,
): Promise<IncomingMessage> {
  return new Promise((done, fail) => {
    const asking = ask(options);
    asking.once("response", done);
    asking.on("error", fail);
    // A change to another protocol that nobody asked for ends the request without an error and without an answer.
    asking.once("close", () => fail(new Error("no answer came")));
    asking.end(body ?? undefined);
  });
}

/** We ask for these two, and some servers send the third one all the same. */
function unpacked(response: IncomingMessage): Readable {
  const how = response.headers["content-encoding"]?.trim().toLowerCase();
  if (how === undefined || how === "" || how === "identity") return response;
  const by = { gzip: createGunzip, "x-gzip": createGunzip, br: createBrotliDecompress };
  const make = how === "deflate" ? createInflate : by[how as keyof typeof by];
  if (make === undefined) {
    const known = /^[a-z0-9-]{1,10}$/.test(how) ? `as ${how}` : "in a way that nobody knows";
    throw new ReaderError("kind", `it is packed ${known}`);
  }
  const out = make();
  response.on("error", (error) => out.destroy(error));
  return response.pipe(out);
}
