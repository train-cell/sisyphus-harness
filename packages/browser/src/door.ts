/**
 * The one door of the browser to the network (plan H9, Appendix B). Chromium knows no other way: every page, redirect, frame, worker, socket
 * and prefetch comes here and says where it wants to go, as to every proxy (`CONNECT host:port`, or `GET http://…`). The door looks at the
 * host, asks whether somebody has allowed it for this run, resolves the name once, judges every address that it stands for, and connects to
 * exactly the address that it has judged. What it refuses is written down. Of an https page it sees the host and nothing more.
 *
 * With the proxy of a company the last step is another one: the proxy is asked for exactly that address. Every judgement stays before it, and an
 * address of this computer never goes there. For a name that nobody here knows the person can let the proxy look it up (`names`). Then no address
 * can be judged. What stays is the yes for this host, the form of its name, and the certificate that the site needs for it.
 *
 * It listens on this computer only, at a random port, and knows its own browser by a secret of the run.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  createServer,
  type IncomingMessage,
  request as onwardTo,
  type Server,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { askWay, type CompanyProxy, NO_PASSWORD } from "./onward.ts";
import { type Allowed, decideAddress, decideHost, decideName, hostOf, isHere } from "./policy.ts";

/** Every address that a name stands for. */
export type Resolve = (host: string) => Promise<readonly string[]>;

/** What did not happen, for the record of the run. */
export interface Refusal {
  readonly where: "network" | "scheme" | "download" | "dialog" | "window";
  /** `host:port`, or the beginning of an address that no network has. */
  readonly target: string;
  readonly reason: string;
}

export interface DoorLimits {
  readonly connections: number;
  /** What a run may take in from outside, in all. */
  readonly bytes: number;
  readonly resolveMs: number;
  readonly connectMs: number;
  /** A connection on which nothing comes and nothing goes. */
  readonly idleMs: number;
}

const LIMITS: DoorLimits = {
  connections: 128,
  bytes: 256 << 20,
  resolveMs: 10_000,
  connectMs: 15_000,
  idleMs: 120_000,
};

export interface DoorOptions {
  readonly allowed: Allowed;
  /** Whether somebody has allowed this `host:port` for the run. */
  readonly mayReach: (target: string) => boolean;
  readonly refused: (refusal: Refusal) => void;
  readonly resolve?: Resolve;
  readonly limits?: Partial<DoorLimits>;
  /** The proxy that the person has named. Nobody goes around it to another computer. */
  readonly proxy?: CompanyProxy;
}

const bySystem: Resolve = async (host) =>
  // Never a question to a name server: every one of these names is this computer (RFC 6761).
  /^(?:.+\.)?localhost$/i.test(host)
    ? ["127.0.0.1", "::1"]
    : (await lookup(host, { all: true })).map(({ address }) => address);

interface Place {
  readonly host: string;
  readonly port: number;
  /** `host:port` as the kernel and the person read it. */
  readonly target: string;
}

const USERNAME = "run";
/** These are for the next one on the way, and never for the site (RFC 9110, 7.6.1). */
const ONLY_HERE = /^(?:connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|host)$/i;

/** The place of an address, or null when it names none that a connection can go to. */
export function placeOf(url: URL): Place | null {
  const host = hostOf(url).toLowerCase();
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (host === "" || port === 0) return null;
  return { host, port, target: `${isIP(host) === 6 ? `[${host}]` : host}:${port}` };
}

/** `host:port` of a tunnel. The same reader as for every address, so nobody reads it in another way afterwards. */
function tunnelOf(authority: string): Place | null {
  const port = /^[^/?#@\\\s]+:(\d{1,5})$/.exec(authority)?.[1];
  // With this scheme no port is the usual one, and so none is left out.
  if (port === undefined || !URL.canParse(`http://${authority}`)) return null;
  const place = placeOf(new URL(`http://${authority}`));
  return place !== null && place.port === Number(port) ? place : null;
}

class Refused extends Error {}
/** The site is not there. That is no refusal of ours. */
class NotThere extends Error {}

export class Door {
  readonly port: number;
  readonly username = USERNAME;
  readonly password: string;
  /** Stands on every answer of the door itself, so that nobody takes it for one of a site. */
  readonly mark = randomBytes(16).toString("base64url");
  readonly #server: Server;
  readonly #options: DoorOptions;
  readonly #limits: DoorLimits;
  readonly #sockets: Set<Duplex>;
  #open = 0;
  #bytes = 0;

  private constructor(
    server: Server,
    sockets: Set<Duplex>,
    password: string,
    options: DoorOptions,
  ) {
    this.#server = server;
    this.#sockets = sockets;
    this.password = password;
    this.#options = options;
    this.#limits = { ...LIMITS, ...options.limits };
    this.port = (server.address() as AddressInfo).port;
  }

  static async open(options: DoorOptions): Promise<Door> {
    const sockets = new Set<Duplex>();
    const server = createServer();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined); // intentionally ignored: a browser that leaves early closes the socket, and that is seen
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", fail);
        done();
      });
    });
    const door = new Door(server, sockets, randomBytes(32).toString("base64url"), options);
    server.on("request", (request, response) => void door.#plain(request, response));
    server.on("connect", (request: IncomingMessage, socket: Socket, head: Buffer) => {
      void door.#tunnel(request, socket, head);
    });
    server.on("clientError", (_error, socket) => {
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      else socket.destroy();
    });
    return door;
  }

  /** Every connection ends, also one in the middle of something. */
  async close(): Promise<void> {
    const closed = new Promise<void>((done) => this.#server.close(() => done()));
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }

  async #plain(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const answer = (status: number) => {
      request.resume();
      if (response.headersSent) return void response.destroy();
      const head = status === 407 ? { "proxy-authenticate": ASKS } : { [MARK]: this.mark };
      response.writeHead(status, { ...head, "content-length": 0 }).end();
    };
    if (!this.#isOurs(request)) return answer(407);
    const text = request.url ?? "";
    const url = URL.canParse(text) ? new URL(text) : null;
    try {
      if (url?.protocol !== "http:") {
        throw this.#refuse(text.slice(0, 80), "a request that is no http goes through a tunnel");
      }
      const socket = await this.#connect(placeOf(url), url.host);
      if (response.destroyed) return void socket.destroy();
      const onward = onwardTo({
        createConnection: () => socket,
        method: request.method,
        path: `${url.pathname}${url.search}`,
        // The host that was judged, whatever the request says itself.
        headers: [...forSite(request.rawHeaders), "Host", url.host, "Connection", "close"],
      });
      // It came paused, so that nothing is lost before somebody listens.
      onward.once("socket", () => socket.resume());
      onward.on("error", () => answer(502));
      // A change to another protocol that nobody asked for ends the request without an error and without an answer.
      onward.once("close", () => response.headersSent || answer(502));
      response.once("close", () => onward.destroy());
      onward.on("response", (from) => {
        from.on("error", () => response.destroy());
        // A site writes the number and the words beside it as it likes. One that no answer may have would be thrown here, where nobody catches
        // it, and the whole program would end. So such a number is no answer, and the words are not handed on.
        const status = from.statusCode ?? 0;
        if (status < 200) return answer(502);
        response.writeHead(status, forSite(from.rawHeaders));
        from.pipe(response);
      });
      request.pipe(onward);
    } catch (error) {
      answer(statusOf(error));
    }
  }

  async #tunnel(request: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    const answer = (status: number) => {
      const ask = status === 407 ? `Proxy-Authenticate: ${ASKS}\r\n` : "";
      client.end(`HTTP/1.1 ${status} ${WORDS[status]}\r\n${ask}Content-Length: 0\r\n\r\n`);
    };
    if (!this.#isOurs(request)) return answer(407);
    const authority = request.url ?? "";
    try {
      const site = await this.#connect(tunnelOf(authority), authority.slice(0, 80), true);
      if (client.destroyed) return void site.destroy();
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      site.write(head);
      client.pipe(site);
      site.pipe(client);
      client.once("close", () => site.destroy());
      // Whoever reads slowly still gets what the site has said last.
      site.once("close", () => client.destroySoon());
    } catch (error) {
      answer(statusOf(error));
    }
  }

  /** The whole judgement and the connection, in this order. Nothing leaves this computer before the last step but the question for the name. */
  async #connect(place: Place | null, written: string, isTunnel = false): Promise<Socket> {
    if (place === null) throw this.#refuse(written, "it names no host and port");
    const { host, port, target } = place;
    const { allowed, mayReach } = this.#options;
    const byItself = decideHost(host, allowed);
    if (!byItself.allowed) throw this.#refuse(target, byItself.reason);
    if (port === this.port) throw this.#refuse(target, "it is the door itself");
    if (!mayReach(target)) throw this.#refuse(target, NOT_ALLOWED);
    if (this.#bytes >= this.#limits.bytes) throw this.#refuse(target, this.#tooMuch);
    if (this.#open >= this.#limits.connections)
      throw this.#refuse(target, `more than ${this.#limits.connections} connections at once`);
    this.#open += 1;
    try {
      const addresses = isIP(host) === 0 ? await this.#resolved(host) : [host];
      if (addresses.length === 0) return this.#counted(await this.#byName(place, isTunnel), target);
      for (const address of addresses) {
        const answer = decideAddress(address, allowed);
        if (!answer.allowed) throw this.#refuse(target, `${host}: ${answer.reason}`);
      }
      for (const address of addresses) {
        const socket = await this.#reach(address, port, target);
        if (socket !== null) return this.#counted(socket, target);
      }
      throw new NotThere(target);
    } catch (error) {
      this.#open -= 1;
      throw error;
    }
  }

  /** Asked once. Nobody asks for the name again: whoever connects gets an address. */
  async #resolved(host: string): Promise<readonly string[]> {
    const { resolve = bySystem } = this.#options;
    const late = Promise.withResolvers<readonly string[]>();
    const timer = setTimeout(() => late.resolve([]), this.#limits.resolveMs);
    try {
      return await Promise.race([resolve(host), late.promise]);
    } catch {
      // intentionally ignored: a name that cannot be asked for is a name without an address, and that is refused
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /** Directly, or through the proxy. Null when nobody answers there. */
  #reach(address: string, port: number, target: string): Promise<Socket | null> {
    const { proxy } = this.#options;
    return proxy === undefined || isHere(address)
      ? this.#dial(address, port)
      : this.#through(proxy, { host: address, port, target });
  }

  /**
   * For a name without an address. Only through a tunnel: there the site has to prove with a certificate that it has this name, so a server
   * inside to which the name leads is not taken for it.
   */
  async #byName(place: Place, isTunnel: boolean): Promise<Socket> {
    const { host, target } = place;
    const { proxy } = this.#options;
    if (proxy?.takesNames !== true) {
      const how = proxy === undefined ? "" : `. ${TO_THE_PROXY}`;
      throw this.#refuse(target, `${host} does not resolve, so it is refused${how}`);
    }
    if (!isTunnel) throw this.#refuse(target, `${host} does not resolve, and ${ONLY_HTTPS}`);
    const answer = decideName(host);
    if (!answer.allowed)
      throw this.#refuse(target, `${host} does not resolve, and ${answer.reason}`);
    return this.#through(proxy, place);
  }

  async #through(proxy: CompanyProxy, { host, port, target }: Place): Promise<Socket> {
    if (proxy.wantsPassword === true) throw this.#refuse(target, NO_PASSWORD);
    const socket = await this.#dial(proxy.host, proxy.port);
    if (socket === null)
      throw this.#refuse(target, "the proxy of config/network.json does not answer");
    const why = await askWay(socket, { host, port }, this.#limits.connectMs);
    if (why !== null) throw this.#refuse(target, why);
    return socket;
  }

  /** Null when nobody answers there, and once the door has closed: the answer for a name can come after that. */
  #dial(address: string, port: number): Promise<Socket | null> {
    if (!this.#server.listening) return Promise.resolve(null);
    const socket = connect({ host: address, port });
    this.#sockets.add(socket);
    socket.once("close", () => this.#sockets.delete(socket));
    return new Promise((done) => {
      socket.setTimeout(this.#limits.connectMs, () => socket.destroy());
      socket.on("error", () => undefined); // intentionally ignored: `close` follows, and it says that there is no connection
      socket.once("close", () => done(null));
      socket.once("connect", () => done(socket));
    });
  }

  #counted(socket: Socket, target: string): Socket {
    socket.setTimeout(this.#limits.idleMs);
    socket.once("close", () => {
      this.#open -= 1;
    });
    socket.on("data", (piece: Buffer) => {
      this.#bytes += piece.length;
      if (this.#bytes < this.#limits.bytes || socket.destroyed) return;
      this.#refuse(target, this.#tooMuch);
      socket.destroy();
    });
    // Somebody listens to the data now, and whoever takes it further is not there yet.
    socket.pause();
    return socket;
  }

  get #tooMuch(): string {
    return `this run has taken in more than ${this.#limits.bytes >> 20} MB`;
  }

  #refuse(target: string, reason: string): Refused {
    this.#options.refused({ where: "network", target, reason });
    return new Refused(reason);
  }

  #isOurs({ headers }: IncomingMessage): boolean {
    const given = Buffer.from(headers["proxy-authorization"] ?? "");
    const right = Buffer.from(
      `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`,
    );
    return given.length === right.length && timingSafeEqual(given, right);
  }
}

/** Nobody has said yes to this host yet. The tool tells the model, which can ask for it. */
export const NOT_ALLOWED = "nobody has allowed this host for the run";
/**
 * The header in which the door says that it has answered itself. No page can read this one, in a request of its own or in a worker: the
 * standard takes it out for every program of a page (Fetch, "forbidden response-header name"). With another name a page could learn the word
 * and send it itself, and we would take it for one that is not there.
 */
export const MARK = "set-cookie2";
const ASKS = 'Basic realm="run"';
const WORDS: Readonly<Record<number, string>> = {
  403: "Forbidden",
  407: "Proxy Authentication Required",
  502: "Bad Gateway",
};

const TO_THE_PROXY = `With "names": "proxy" in config/network.json your proxy looks up the name of an https page`;

const ONLY_HTTPS = "only an https page is looked up by the proxy";

const statusOf = (error: unknown): number => (error instanceof Refused ? 403 : 502);

/** Headers that are for the one at the other end, as they came: some of them stand there more than once. */
function forSite(raw: readonly string[]): string[] {
  const pairs = Array.from({ length: raw.length / 2 }, (_, at) => raw.slice(2 * at, 2 * at + 2));
  const named = pairs
    .filter(([name]) => name?.toLowerCase() === "connection")
    .flatMap(([, value]) => (value ?? "").toLowerCase().split(","))
    .map((name) => name.trim());
  return pairs
    .filter(([name = ""]) => !ONLY_HERE.test(name) && !named.includes(name.toLowerCase()))
    .flat();
}
