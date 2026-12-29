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
  type McpRequestOptions,
  McpSessionExpiredError,
  type McpTransport,
  type ProgressNotification,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import { BRAND } from "@harness/protocol";
import { byForm, type Decision, type KernelLine, ToolError } from "@harness/tools";
import { type Failure, failureOf, wordsOf } from "./errors.ts";
import { HeldProgram, type HeldPrograms } from "./held.ts";
import { boundTo, type Fetch } from "./http.ts";
import { type Program, type ProgramEnd, ServerProgram } from "./program.ts";
import { PerSecond } from "./rate.ts";
import {
  DEFAULT_SERVER_LIMITS,
  type ProgramSettings,
  type ServerLimits,
  type ServerSettings,
} from "./settings.ts";

export interface ConnectionPlace {
  /** Where a program starts. */
  readonly project: string;
  /** Each program gets a folder of its own below this one as its home, for its settings and caches. */
  readonly homes: string;
  /** The way to a server with an address, asked at each connection. Null or absent: as nobody, with `send`. */
  readonly wayTo?: () => Promise<Fetch | null>;
  /** How a message as nobody leaves this program. Absent: directly. */
  readonly send?: Fetch;
  /** How a program starts that gets stored keys. Absent: it does not. */
  readonly held?: HeldPrograms;
  /**
   * Asked before every start. `isAgain`: it has run before, and what it consists of may have changed since then. `isSignedIn`: it hears the
   * run in the name of the person.
   */
  readonly mayStart: (
    start: { readonly isAgain: boolean; readonly isSignedIn: boolean },
    signal: AbortSignal,
  ) => Promise<Decision>;
}

export type Exchange<T> =
  | { readonly kind: "result"; readonly result: T }
  /** `program`: what is certain about the end of the program. Null for a server that is not ours to end. */
  | {
      readonly kind: "failed";
      readonly failure: Failure;
      readonly program: ProgramEnd | null;
      /** The request never left this program. */
      readonly notSent: boolean;
    };

export type CallEnd = Exchange<CallToolResult>;

interface Session {
  readonly client: McpClient;
  /** Null for a server elsewhere. */
  program: Program | null;
}

/** Nobody has allowed the start, so nothing was started and nothing was sent. */
class NotAllowed extends ToolError {}

/** Programs of the system and of the usual package managers. Whatever else the user has in the path is not passed on. */
const PATHS = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/** Lists are read again at most this often after a server said that its tools have changed. */
const LIST_AGAIN_MS = 250;
const MAX_LISTS = 100;

export class McpConnection {
  readonly settings: ServerSettings;
  readonly limits: ServerLimits;
  readonly #place: ConnectionPlace;
  readonly #onTools: (tools: readonly ListedTool[]) => void;
  #session: Session | null = null;
  /** A start that is on its way, and the signal of whoever has asked for it. */
  #opening: { readonly work: Promise<Session>; readonly signal: AbortSignal } | null = null;
  /** Programs that have not ended yet, also when their session is over already. */
  readonly #programs = new Set<Program>();
  #starts = 0;
  #hasRun = false;
  /** Aborted when it is closed for good, also while somebody is still asked about a start. */
  readonly #closed = new AbortController();
  /** Aborted when the session has to end now. Whatever starts later has a new one. */
  #turn = new AbortController();
  #isOff = false;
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

  /** Never sends a request again because of a failure. */
  call(
    name: string,
    values: { readonly [name: string]: unknown },
    signal: AbortSignal,
    onProgress?: (said: ProgressNotification) => void,
  ): Promise<CallEnd> {
    const heard = onProgress === undefined ? {} : { onProgress };
    return this.exchange(
      (client, options) => client.callTool(name, { ...values }, { ...options, ...heard }),
      signal,
    );
  }

  /** Whether the server has said in its start that it offers this. Nothing is asked of it here. */
  offers(kind: "resources" | "prompts"): boolean {
    return this.#session?.client.serverCapabilities?.[kind] !== undefined;
  }

  /**
   * One request to the server and what became of it: a call, or a read that changes nothing. Never sends the request again
   * because of a failure.
   */
  async exchange<T>(
    send: (client: McpClient, options: McpRequestOptions) => Promise<T>,
    signal: AbortSignal,
  ): Promise<Exchange<T>> {
    let session: Session;
    try {
      session = await this.#ready(signal);
    } catch (error) {
      const failure: Failure = signal.aborted
        ? { kind: "stopped" }
        : { kind: error instanceof NotAllowed ? "refused" : "lost", text: wordsOf(error) };
      return { kind: "failed", failure, program: null, notSent: true };
    }
    // For the client each word about how far it is begins its time anew. For the person the limit is the limit.
    const limit = AbortSignal.timeout(this.limits.callMs);
    try {
      const options = { signal: AbortSignal.any([signal, limit]), timeoutMs: this.limits.callMs };
      const result = await send(session.client, options);
      // It works, so what ended it before is over.
      this.#starts = 1;
      return { kind: "result", result };
    } catch (error) {
      const why = failureOf(error);
      const isLate = why.kind === "stopped" && limit.aborted && !signal.aborted;
      const failure: Failure = isLate ? { kind: "timeout" } : why;
      // The next call gets a new session. This one was not taken, and it is not sent again by itself.
      if (error instanceof McpSessionExpiredError) await this.#stop(session, true);
      // The client has told the server. Whether the server cares shows only in the end of its program.
      const isCancelled = failure.kind === "timeout" || failure.kind === "stopped";
      const program = isCancelled ? await this.#stop(session) : await this.#endOf(session, failure);
      return { kind: "failed", failure, program, notSent: false };
    }
  }

  /** Off: the session ends, also one that is only on its way, and nothing starts it, not even a call that was asked for before. */
  async switchOff(): Promise<void> {
    this.#isOff = true;
    await this.#pause();
  }

  /** The person wants it, so the count of ends that stops a server starts over. Each start is asked for again. */
  switchOn(): void {
    this.#isOff = false;
    this.#starts = 0;
    this.#trouble = null;
  }

  /** Whatever is there ends. The next question starts it as if it had never run. */
  async anew(): Promise<void> {
    await this.#pause();
    this.switchOn();
  }

  async #pause(): Promise<void> {
    this.#turn.abort();
    this.#turn = new AbortController();
    const opening = this.#opening;
    this.#opening = null;
    const session = this.#session;
    if (session !== null) await this.#stop(session, true);
    await opening?.work.catch(() => null); // intentionally ignored: whoever has asked for the start hears why it ended
  }

  /** Whether the server answers. */
  ping(signal: AbortSignal): Promise<Exchange<void>> {
    return this.exchange((client, options) => client.ping(options), signal);
  }

  /** Ends the connection and the program for good. */
  async close(): Promise<ProgramEnd | null> {
    this.#closed.abort();
    const opening = await this.#opening?.work.catch(() => null); // intentionally ignored: it is closed in any case
    const session = this.#session ?? opening ?? null;
    const own = session === null ? null : await this.#stop(session, true);
    // One that is being stopped, or whose connection broke, belongs to no session any more. Nothing may be left of it either.
    const others = await Promise.all([...this.#programs].map((program) => program.stop()));
    return others.find(({ ended }) => !ended) ?? own ?? others.at(-1) ?? null;
  }

  /** A connection that broke: its program is ending or was the reason. An answered error leaves it as it is. */
  async #endOf(session: Session, failure: Failure): Promise<ProgramEnd | null> {
    return failure.kind === "lost" ? this.#stop(session) : null;
  }

  async #stop(session: Session, isLast = false): Promise<ProgramEnd | null> {
    // A server elsewhere does not end with one call, and the next call can use the same session.
    if (session.program === null && !isLast) return null;
    if (this.#session === session) this.#session = null;
    const closing = session.client.close().catch(() => undefined); // intentionally ignored: the end of the program is what counts
    // The client waits for the end of a program without a limit, so nobody waits for the client.
    if (session.program !== null) return session.program.stop();
    await closing;
    return null;
  }

  /** Several wait for one start. When the one who has asked for it goes away, the others ask for another. */
  async #ready(signal: AbortSignal): Promise<Session> {
    for (;;) {
      this.#mustBeWanted();
      if (this.#session !== null) return this.#session;
      const opening = this.#opening ?? this.#begin(signal);
      try {
        return await stoppable(opening.work, signal);
      } catch (error) {
        const isLeft = opening.signal.aborted && !signal.aborted;
        if (!isLeft) throw error;
      }
    }
  }

  #begin(signal: AbortSignal) {
    const work = this.#connect(signal).finally(() => {
      if (this.#opening === opening) this.#opening = null;
    });
    const opening = { work, signal };
    this.#opening = opening;
    return opening;
  }

  #mustBeWanted(): void {
    if (this.#closed.signal.aborted) throw closed();
    if (this.#isOff)
      throw new NotAllowed("ERR_MCP_OFF", "it is off for this run. Switch it on first", "none");
  }

  async #connect(signal: AbortSignal): Promise<Session> {
    const { connectMs, restarts } = this.limits;
    if (this.#starts > restarts) {
      const text = `the server ended ${this.#starts} times and is not started again. ${this.#trouble ?? ""}`;
      throw new ToolError("ERR_MCP_START", text.trim(), "none");
    }
    const stop = AbortSignal.any([signal, this.#closed.signal, this.#turn.signal]);
    const carried = await stoppable(this.#place.wayTo?.() ?? Promise.resolve(null), stop);
    // Nobody is asked about a key that then would not go along.
    if (this.settings.kind === "http" && this.settings.key !== undefined && carried === null)
      throw new ToolError("ERR_MCP_KEY", "it wants a key, and only the kernel can add one", "none");
    const held = await this.#heldBy(stop);
    const start = { isAgain: this.#hasRun, isSignedIn: carried !== null };
    const decision = await stoppable(this.#place.mayStart(start, stop), stop);
    if (!decision.allow) throw new NotAllowed(decision.code, decision.reason, "none");
    this.#starts += 1;
    this.#hasRun = true;
    const client = new McpClient({
      name: BRAND.command,
      version: "0.1.0",
      connectTimeoutMs: connectMs,
      requestTimeoutMs: this.limits.callMs,
    });
    const session: Session = { client, program: null };
    const give = (why: string) => {
      this.#trouble ??= why;
      void this.#stop(session, true);
    };
    const program =
      held === null
        ? null
        : new HeldProgram(() => held(decision.approvalId ?? ""), {
            maxMessageBytes: this.limits.messageBytes,
            onFlood: give,
          });
    const transport = this.#transport(session, carried ?? this.#place.send ?? fetch, give, program);
    this.#watch(session, transport, give);
    try {
      await stoppable(client.connect(transport), stop);
      await this.#list(session, stop);
      stop.throwIfAborted();
    } catch (error) {
      const words = byForm(session.program?.stderr.trim() ?? "");
      await this.#stop(session, true);
      if (stop.aborted) {
        // Somebody has ended it on purpose, so nothing is wrong with the server.
        this.#mustBeWanted();
        throw new ToolError("ERR_TOOL_STOPPED", "it was stopped", "none");
      }
      const why =
        this.#trouble ??
        (error instanceof ToolError && ["ERR_MCP_SIGN_IN", "ERR_MCP_KEY"].includes(error.code)
          ? error.message
          : `the server gives no usable answer: ${wordsOf(error)}`);
      this.#trouble = words === "" ? why : `${why}. Its last words: ${wordsOf(words.slice(-300))}`;
      if (error instanceof ToolError) throw error;
      throw new ToolError("ERR_MCP_START", this.#trouble, "none");
    }
    this.#session = session;
    this.#trouble = null;
    return session;
  }

  /** How this server starts when its program gets keys, and null for every other one. */
  async #heldBy(
    signal: AbortSignal,
  ): Promise<((approvalId: string) => Promise<KernelLine>) | null> {
    const { settings } = this;
    if (settings.kind !== "stdio" || settings.keys === undefined) return null;
    const { held } = this.#place;
    if (held === undefined)
      throw new ToolError(
        "ERR_MCP_KEY",
        "it wants a key, and only the kernel can give one",
        "none",
      );
    await stoppable(held.check(settings), signal);
    return (approvalId) => held.start(settings, approvalId);
  }

  #transport(
    session: Session,
    send: Fetch,
    onFlood: (why: string) => void,
    held: HeldProgram | null,
  ): McpTransport {
    const { settings, limits } = this;
    if (settings.kind === "http") {
      return new StreamableHttpTransport({
        url: settings.url,
        headers: { ...settings.headers },
        fetch: boundTo(settings, send, onFlood),
        maxMessageBytes: limits.messageBytes,
      });
    }
    const program = held ?? this.#ownProgram(settings, onFlood);
    session.program = program;
    this.#programs.add(program);
    void program.ended.then(({ ended }) => {
      if (ended) this.#programs.delete(program);
    });
    return program.transport;
  }

  #ownProgram(settings: ProgramSettings, onFlood: (why: string) => void): ServerProgram {
    const { limits } = this;
    const home = join(this.#place.homes, settings.name);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    return new ServerProgram({
      command: settings.command,
      args: settings.args ?? [],
      folder: this.#place.project,
      onFlood,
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
  }

  /** What no server should do ends it: it writes no messages, answers what nobody asked, or never stops talking. */
  #watch(session: Session, transport: McpTransport, give: (why: string) => void): void {
    const { defects, notices, messageBytes } = this.limits;
    let wrong = 0;
    session.client.onError((error) => {
      wrong += 1;
      if (/ exceeds \d+ bytes$/.test(error.message))
        give(`it sent more than ${messageBytes} bytes at once`);
      else if (wrong > defects)
        give(`it sent ${wrong} things that are no answer: ${wordsOf(error)}`);
    });
    const heard = new PerSecond(notices);
    transport.onMessage((message) => {
      if ("method" in message && !heard.add(1))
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

const closed = () => new ToolError("ERR_MCP_CLOSED", "the server was closed", "none");
