/**
 * Who may speak with the server (plan Appendix C "Session policy"). A code from the terminal is exchanged once for a session. The browser
 * keeps the key of the session in a cookie that no script can read, and only a digest of it is kept here. Nothing of it is written to a
 * disk, so every session ends with the server.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { KernelClient } from "@harness/protocol";
import { ApiError } from "./errors.ts";
import { LIMITS } from "./limits.ts";

/** What a session may see. It can never do more than the person at this computer. */
export interface Grant {
  /** IDs of projects, or null: all projects of the person. */
  readonly projects: ReadonlySet<string> | null;
}

export const allows = (grant: Grant, projectId: string | undefined): boolean =>
  grant.projects === null || (projectId !== undefined && grant.projects.has(projectId));

const CODE_MS = 10 * 60_000;
const SESSION_MS = 12 * 60 * 60_000;
/** The lifetime of the cookie, in seconds: the same twelve hours. */
export const SESSION_SECONDS = SESSION_MS / 1_000;
const TICKET_MS = 15_000;
const MOST_TRIES = 5;
const MOST_SESSIONS = 8;

/** Without I, L, O and U, which people read as other signs. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LETTERS = 8;
/** Signs that look like a letter of a code: the ones that were left out, and the capitals of a Greek keyboard. */
const LOOKALIKES: Readonly<Record<string, string>> = {
  O: "0",
  I: "1",
  L: "1",
  Α: "A",
  Β: "B",
  Ε: "E",
  Ζ: "Z",
  Η: "H",
  Ι: "1",
  Κ: "K",
  Μ: "M",
  Ν: "N",
  Ο: "0",
  Ρ: "P",
  Τ: "T",
  Υ: "Y",
  Χ: "X",
};

/** Who the session speaks for: the person at this computer, or a paired device, which may use only the mobile routes. */
export type SessionKind = "local" | "device";

export interface Session {
  readonly id: string;
  readonly kind: SessionKind;
  /**
   * For a device session: the ID of the device, and its own connection to the kernel, which the kernel checks by the device's grant. The
   * token of the device is kept here only, for as long as the session lives. No answer holds it. Null for the person at this computer.
   */
  readonly device: {
    readonly id: string;
    readonly line: KernelLine;
    readonly acts: boolean;
  } | null;
  readonly csrf: string;
  readonly grant: Grant;
  readonly expiresAt: number;
  /** Aborted when the session ends. Its streams and its connection end with it. */
  readonly ended: AbortSignal;
  /** The connection of this session to the kernel. */
  readonly kernel: KernelLine;
}

/** One connection to the kernel. It is opened when somebody needs it, and again after it was lost for good. */
export class KernelLine {
  readonly #open: () => Promise<KernelClient>;
  #client: Promise<KernelClient> | null = null;
  #isClosed = false;

  constructor(open: () => Promise<KernelClient>) {
    this.#open = open;
  }

  async client(): Promise<KernelClient> {
    if (this.#isClosed) throw ended();
    this.#client ??= this.#open().catch((error: unknown) => {
      this.#client = null;
      throw error;
    });
    const client = await this.#client;
    if (!this.#isClosed) return client;
    client.close();
    throw ended();
  }

  /** The kernel has gone. The next caller finds or starts it anew. Callers that saw the same loss share the new connection. */
  async drop(lost: KernelClient): Promise<void> {
    // intentionally ignored: whoever opened it has got its error, and then there is nothing to drop
    if ((await this.#client?.catch(() => null)) !== lost) return;
    this.#client = null;
    lost.close();
  }

  close(): void {
    this.#isClosed = true;
    // intentionally ignored: whoever opened it has got its error
    this.#client?.then((client) => client.close()).catch(() => undefined);
  }
}

interface Code {
  readonly digest: Buffer;
  readonly until: number;
  readonly grant: Grant;
  tries: number;
}
interface Open extends Session {
  readonly end: AbortController;
  usedAt: number;
}

export interface SessionOptions {
  readonly openKernel: () => Promise<KernelClient>;
  /** A connection as a paired device, by the token of the device. The command gives it. */
  readonly openDevice?: (token: string) => Promise<KernelClient>;
  readonly now?: () => number;
}

export class Sessions {
  readonly #options: SessionOptions;
  readonly #now: () => number;
  #code: Code | null = null;
  /** By the digest of the key in the cookie. */
  readonly #open = new Map<string, Open>();
  readonly #tickets = new Map<string, { readonly session: Open; readonly until: number }>();

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** A new code for the terminal. The one before it is worth nothing from now on. */
  code(grant: Grant): string {
    const letters = [...randomBytes(CODE_LETTERS)].map((byte) => LETTERS[byte % LETTERS.length]);
    const code = letters.join("");
    this.#code = { digest: digest(code), until: this.#now() + CODE_MS, grant, tries: 0 };
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  }

  /** The key for the cookie, and the session that it opens. The code is worth nothing afterwards. */
  begin(typed: string): { readonly key: string; readonly session: Session } {
    const code = this.#code;
    if (code === null || code.until <= this.#now()) {
      this.#code = null;
      throw new ApiError(
        401,
        "ERR_CODE",
        "this code is not valid any more. The terminal gives a new one",
      );
    }
    if (!timingSafeEqual(code.digest, digest(plain(typed)))) {
      code.tries += 1;
      if (code.tries < MOST_TRIES)
        throw new ApiError(401, "ERR_CODE", "this is not the code of the terminal");
      this.#code = null;
      throw new ApiError(429, "ERR_CODE", "too many wrong codes. The terminal gives a new one");
    }
    this.#code = null;
    return this.#start("local", null, code.grant);
  }

  /**
   * The session of a paired device, bound to its ID, with the grant of the owner who let it in, and with its own connection to the kernel
   * by `token`. The connection is opened first, so a device that the kernel does not let in gets no session. The session ends when the
   * device is withdrawn, and with the server. It may use the mobile routes only (`routes/web.ts`).
   */
  async beginDevice(
    deviceId: string,
    token: string,
    grant: Grant,
    actsForOwner: boolean,
  ): Promise<{ readonly key: string; readonly session: Session }> {
    const open = this.#options.openDevice;
    if (open === undefined) throw new Error("a device session needs the connection of its device");
    const line = new KernelLine(() => open(token));
    try {
      await line.client();
    } catch (error) {
      line.close();
      throw error;
    }
    return this.#start("device", { id: deviceId, line, acts: actsForOwner }, grant);
  }

  /** The sessions of devices that are open now. */
  ofDevices(): readonly Session[] {
    return [...this.#open.values()].filter(({ kind }) => kind === "device");
  }

  #start(
    kind: SessionKind,
    device: { readonly id: string; readonly line: KernelLine; readonly acts: boolean } | null,
    grant: Grant,
  ): { readonly key: string; readonly session: Session } {
    this.#sweep();
    // Whoever has the code sits at the terminal. A browser that was closed long ago must not keep them out.
    while (this.#open.size >= MOST_SESSIONS) {
      const [oldest] = [...this.#open].sort(([, a], [, b]) => a.usedAt - b.usedAt);
      if (oldest !== undefined) this.#drop(...oldest);
    }
    const key = secret();
    const end = new AbortController();
    const session: Open = {
      id: secret(),
      kind,
      device,
      csrf: secret(),
      grant,
      expiresAt: this.#now() + SESSION_MS,
      usedAt: this.#now(),
      end,
      ended: end.signal,
      kernel: new KernelLine(this.#options.openKernel),
    };
    this.#open.set(nameOf(key), session);
    return { key, session };
  }

  /** Ends every session of a device at once: its streams close, and its tickets are worth nothing. */
  endDevice(deviceId: string): void {
    for (const [name, open] of this.#open) if (open.device?.id === deviceId) this.#drop(name, open);
  }

  /**
   * The session of a cookie, or null. A listener takes only the kind that begins there: a program can send any cookie to any port, and
   * what a device may do goes over HTTPS alone.
   */
  find(key: string | undefined, kind: SessionKind): Session | null {
    if (key === undefined) return null;
    this.#sweep();
    const found = this.#open.get(nameOf(key));
    if (found?.kind !== kind) return null;
    found.usedAt = this.#now();
    return found;
  }

  end(session: Session): void {
    for (const [name, open] of this.#open) if (open.id === session.id) this.#drop(name, open);
  }

  /** A ticket for one WebSocket, for the next 15 seconds. */
  ticket(session: Session): string {
    this.#sweep();
    const open = [...this.#open.values()].find(({ id }) => id === session.id);
    if (open === undefined) throw ended();
    // Each session has its own number, so nobody uses up the tickets of somebody else.
    const waiting = [...this.#tickets.values()].filter((one) => one.session === open).length;
    if (waiting >= LIMITS[open.kind].tickets)
      throw new ApiError(
        429,
        "ERR_TOO_MANY_TICKETS",
        "too many tickets wait. Try again soon",
        "safe",
      );
    const ticket = secret();
    this.#tickets.set(nameOf(ticket), { session: open, until: this.#now() + TICKET_MS });
    return ticket;
  }

  /** The session of a ticket, or null. The ticket is worth nothing afterwards. Its kind has to fit the listener, as for a cookie. */
  redeem(ticket: string, kind: SessionKind): Session | null {
    this.#sweep();
    const name = nameOf(ticket);
    const found = this.#tickets.get(name);
    this.#tickets.delete(name);
    return found?.session.kind === kind ? found.session : null;
  }

  /** Ends every session whose time is over. The server calls it by a clock too, so that a stream does not outlive its session. */
  sweep(): void {
    this.#sweep();
  }

  close(): void {
    this.#code = null;
    for (const [name, open] of this.#open) this.#drop(name, open);
  }

  #sweep(): void {
    const now = this.#now();
    for (const [name, open] of this.#open) if (open.expiresAt <= now) this.#drop(name, open);
    for (const [name, { until }] of this.#tickets) if (until <= now) this.#tickets.delete(name);
  }

  #drop(name: string, open: Open): void {
    this.#open.delete(name);
    for (const [ticket, { session }] of this.#tickets)
      if (session === open) this.#tickets.delete(ticket);
    open.end.abort();
    open.kernel.close();
    open.device?.line.close();
  }
}

/** Compares two secrets in the same time, however many letters are right. */
export const isSame = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

/** 256 random bits. */
const secret = (): string => randomBytes(32).toString("base64url");
const digest = (text: string): Buffer => createHash("sha256").update(text).digest();
const nameOf = (key: string): string => digest(key).toString("hex");

const ended = () => new ApiError(401, "ERR_SESSION", "this session has ended. Sign in again");

function plain(typed: string): string {
  const letters = typed.normalize("NFC").toUpperCase().replace(/[\s-]/g, "");
  return [...letters].map((letter) => LOOKALIKES[letter] ?? letter).join("");
}
