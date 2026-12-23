/**
 * One server and its connection (plan H4). It starts when it is needed, it is stopped when it does what no server should, and
 * a call that was cancelled is over only when the program behind it has ended.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type CallToolResult,
  type Tool as ListedTool,
  McpClient,
  McpSessionExpiredError,
  type McpTransport,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import { BRAND } from "@harness/protocol";
import { ToolError } from "@harness/tools";
import { type Failure, failureOf, wordsOf } from "./errors.ts";
import { type ProgramEnd, ServerProgram } from "./program.ts";
import { DEFAULT_SERVER_LIMITS, type ServerLimits, type ServerSettings } from "./settings.ts";

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ConnectionPlace {
  /** Where a program starts. */
  readonly project: string;
  /** Each program gets a folder of its own below this one as its home, for its settings and caches. */
  readonly homes: string;
  readonly fetch?: Fetch;
}

export type CallEnd =
  | { readonly kind: "result"; readonly result: CallToolResult }
  /** `program`: what is certain about the end of the program. Null for a server that is not ours to end. */
  | {
      readonly kind: "failed";
      readonly failure: Failure;
      readonly program: ProgramEnd | null;
      /** The request never left this program. */
      readonly notSent: boolean;
    };

interface Session {
  readonly client: McpClient;
  readonly program: ServerProgram | null;
}

/** Programs of the system and of the usual package managers. Whatever else the user has in the path is not passed on. */
const PATHS = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const SECOND = 1_000;
/** Lists are read again at most this often after a server said that its tools have changed. */
const LIST_AGAIN_MS = 250;
const MAX_LISTS = 100;

export class McpConnection {
  readonly settings: ServerSettings;
  readonly limits: ServerLimits;
  readonly #place: ConnectionPlace;
  readonly #onTools: (tools: readonly ListedTool[]) => void;
  #session: Session | null = null;
  #opening: Promise<Session> | null = null;
  #starts = 0;
  #closed = false;
  /** Why the server was stopped by this side, for the next one who asks. */
  #trouble: string | null = null;

  /** `onTools` hears every list that the server gives, the first one too. */
  constructor(
    settings: ServerSettings,
    place: ConnectionPlace,
    onTools: (tools: readonly ListedTool[]) => void,
  ) {
    this.settings = settings;
    this.limits = { ...DEFAULT_SERVER_LIMITS, ...settings.limits };
    this.#place = place;
    this.#onTools = onTools;
  }

  get isOpen(): boolean {
    return this.#session !== null;
  }

  /** Why the connection is not there, in words for a person. */
  get trouble(): string | null {
    return this.#trouble;
  }

  /** Connects and reads the list of tools, unless that has happened already. */
  async open(signal: AbortSignal): Promise<void> {
    await this.#ready(signal);
  }

  /** Never sends a request twice. */
  async call(
    name: string,
    values: { readonly [name: string]: unknown },
    signal: AbortSignal,
  ): Promise<CallEnd> {
    let session: Session;
    try {
      session = await this.#ready(signal);
    } catch (error) {
      const failure: Failure = signal.aborted
        ? { kind: "stopped" }
        : { kind: "lost", text: wordsOf(error) };
      return { kind: "failed", failure, program: null, notSent: true };
    }
    try {
      const options = { signal, timeoutMs: this.limits.callMs };
      const result = await session.client.callTool(name, { ...values }, options);
      // It works, so what ended it before is over.
      this.#starts = 1;
      return { kind: "result", result };
    } catch (error) {
      const failure = failureOf(error);
      // The next call gets a new session. This one was not taken, and it is not sent again by itself.
      if (error instanceof McpSessionExpiredError) await this.#stop(session, true);
      // The client has told the server. Whether the server cares shows only in the end of its program.
      const isCancelled = failure.kind === "timeout" || failure.kind === "stopped";
      const program = isCancelled ? await this.#stop(session) : await this.#endOf(session, failure);
      return { kind: "failed", failure, program, notSent: false };
    }
  }

  /** Ends the connection and the program for good. */
  async close(): Promise<ProgramEnd | null> {
    this.#closed = true;
    const opening = await this.#opening?.catch(() => null); // intentionally ignored: it is closed in any case
    const session = this.#session ?? opening ?? null;
    return session === null ? null : this.#stop(session, true);
  }

  /** A connection that broke: its program is ending or was the reason. An answered error leaves it as it is. */
  async #endOf(session: Session, failure: Failure): Promise<ProgramEnd | null> {
    return failure.kind === "lost" ? this.#stop(session) : null;
  }

  async #stop(session: Session, isLast = false): Promise<ProgramEnd | null> {
    // A server elsewhere does not end with one call, and the next call can use the same session.
    if (session.program === null && !isLast) return null;
    if (this.#session === session) this.#session = null;
    await session.client.close().catch(() => undefined); // intentionally ignored: the end of the program is what counts
    return session.program === null ? null : session.program.stop();
  }

  #ready(signal: AbortSignal): Promise<Session> {
    if (this.#closed) throw new ToolError("ERR_MCP_CLOSED", "the server was closed", "none");
    if (this.#session !== null) return Promise.resolve(this.#session);
    this.#opening ??= this.#connect(signal).finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }

  async #connect(signal: AbortSignal): Promise<Session> {
    const { connectMs, restarts } = this.limits;
    if (this.#starts > restarts) {
      const text = `the server ended ${this.#starts} times and is not started again. ${this.#trouble ?? ""}`;
      throw new ToolError("ERR_MCP_START", text.trim(), "none");
    }
    this.#starts += 1;
    const { transport, program } = this.#transport();
    const client = new McpClient({
      name: BRAND.command,
      version: "0.1.0",
      connectTimeoutMs: connectMs,
      requestTimeoutMs: this.limits.callMs,
    });
    const session: Session = { client, program };
    this.#watch(session, transport);
    try {
      await stoppable(client.connect(transport), signal);
      await this.#list(session, signal);
      if (this.#closed) throw new ToolError("ERR_MCP_CLOSED", "the server was closed", "none");
    } catch (error) {
      const words = program?.stderr.trim() ?? "";
      await this.#stop(session, true);
      const why = this.#trouble ?? `the server gives no usable answer: ${wordsOf(error)}`;
      this.#trouble = words === "" ? why : `${why}. Its last words: ${wordsOf(words.slice(-300))}`;
      if (error instanceof ToolError) throw error;
      throw new ToolError("ERR_MCP_START", this.#trouble, "none");
    }
    this.#session = session;
    this.#trouble = null;
    return session;
  }

  #transport(): { transport: McpTransport; program: ServerProgram | null } {
    const { settings, limits } = this;
    if (settings.kind === "http") {
      const transport = new StreamableHttpTransport({
        url: settings.url,
        headers: { ...settings.headers },
        fetch: staysThere(this.#place.fetch ?? fetch),
        maxMessageBytes: limits.messageBytes,
      });
      return { transport, program: null };
    }
    const home = join(this.#place.homes, settings.name);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const program = new ServerProgram({
      command: settings.command,
      args: settings.args ?? [],
      folder: this.#place.project,
      env: {
        PATH: [dirname(process.execPath), ...PATHS].join(":"),
        HOME: home,
        TMPDIR: home,
        LANG: "en_US.UTF-8",
        ...settings.env,
      },
      maxMessageBytes: limits.messageBytes,
      stopMs: limits.stopMs,
    });
    return { transport: program.transport, program };
  }

  /** What no server should do ends it: it writes no messages, answers what nobody asked, or never stops talking. */
  #watch(session: Session, transport: McpTransport): void {
    const { defects, notices, messageBytes } = this.limits;
    const give = (why: string) => {
      this.#trouble ??= why;
      void this.#stop(session, true);
    };
    let wrong = 0;
    session.client.onError((error) => {
      wrong += 1;
      if (/ exceeds \d+ bytes$/.test(error.message))
        give(`it sent more than ${messageBytes} bytes at once`);
      else if (wrong > defects)
        give(`it sent ${wrong} things that are no answer: ${wordsOf(error)}`);
    });
    let since = performance.now();
    let heard = 0;
    transport.onMessage((message) => {
      if (!("method" in message)) return;
      const now = performance.now();
      if (now - since > SECOND) [since, heard] = [now, 0];
      heard += 1;
      if (heard > notices)
        give(`it sent more than ${notices} messages in a second that nobody asked for`);
    });
    session.client.onClose(() => {
      if (this.#session === session) this.#session = null;
    });
    let lists = 0;
    let planned = false;
    session.client.onNotification("notifications/tools/list_changed", () => {
      if (planned || lists >= MAX_LISTS) return;
      planned = true;
      lists += 1;
      const again = async () => {
        planned = false;
        if (this.#session !== session) return;
        await this.#list(session, new AbortController().signal);
      };
      setTimeout(() => {
        again().catch((error: unknown) =>
          give(`its new list of tools cannot be read: ${wordsOf(error)}`),
        );
      }, LIST_AGAIN_MS).unref();
    });
  }

  async #list(session: Session, signal: AbortSignal): Promise<void> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(this.limits.listMs)]);
    const tools = await session.client.listTools({ signal: limit, timeoutMs: this.limits.listMs });
    this.#onTools(tools);
  }
}

/** The start of a server has no signal of its own, so nobody waits for it after the signal. The caller ends it. */
async function stoppable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const stop = Promise.withResolvers<never>();
  const onAbort = () => stop.reject(new ToolError("ERR_TOOL_STOPPED", "it was stopped", "none"));
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([work, stop.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    work.catch(() => undefined); // intentionally ignored: whoever stopped it knows why it ended
  }
}

/** The kernel was asked about one address, so an answer that leads to another one is an error. */
function staysThere(send: Fetch): Fetch {
  return async (input, init) => {
    const response = await send(input, { ...init, redirect: "manual" });
    if (response.status < 300 || response.status > 399) return response;
    await response.body?.cancel();
    throw new ToolError(
      "ERR_MCP_REDIRECT",
      "the server leads to another address, which nobody has allowed",
    );
  };
}
