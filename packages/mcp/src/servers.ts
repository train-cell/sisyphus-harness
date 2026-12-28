/**
 * All servers of a run (plan H4). Each one is started only after the kernel, or somebody whom it asks, has said yes to it.
 * Its tools go on the shelf, and when it changes them the shelf changes: what the model was sent before stays as it is.
 */
import {
  type Decision,
  type Judges,
  mayHappen,
  mayStartOutside,
  type Outcome,
  oneLine,
  ToolError,
  type ToolRegistry,
} from "@harness/tools";
import { type ConnectionPlace, McpConnection } from "./connection.ts";
import { wordsOf } from "./errors.ts";
import type { ProgramEnd } from "./program.ts";
import {
  contentsText,
  fromOutside,
  LINE,
  type ListedMessage,
  type ListedPrompt,
  listing,
  messagesText,
  promptLine,
  resourceLine,
} from "./reading.ts";
import {
  checkSettings,
  type ProgramSettings,
  requestFor,
  type ServerSettings,
} from "./settings.ts";
import { failed, type Refused, sourceOf, toolsOf } from "./tools.ts";

export interface McpServersOptions extends Judges {
  readonly servers: readonly ServerSettings[];
  readonly registry: ToolRegistry;
  /** A private folder of the harness. Each program gets one below it as its home. */
  readonly homes: string;
  readonly fetch?: ConnectionPlace["fetch"];
}

export interface ServerStatus {
  readonly name: string;
  /** `waiting`: it was not started yet. `idle`: it has ended and starts again with the next call. `off`: switched off for this run. */
  readonly state: "waiting" | "ready" | "idle" | "failed" | "closed" | "off";
  readonly tools: readonly string[];
  readonly refused: readonly Refused[];
  /** Why it has failed, in words for a person. */
  readonly problem: string | null;
  /** Off only when the person switched it off for this run. */
  readonly on: boolean;
  /** What the server said in its start that it offers beside its tools. */
  readonly offers: { readonly resources: boolean; readonly prompts: boolean };
}

interface Server {
  readonly connection: McpConnection;
  refused: readonly Refused[];
  problem: string | null;
  hasBegun: boolean;
  /** Switched off for this run: it is not started, and its tools are not on the shelf. */
  off: boolean;
}

export class McpServers {
  readonly #options: McpServersOptions;
  readonly #servers: readonly Server[];
  #closed = false;

  constructor(options: McpServersOptions) {
    const { servers, contract, homes } = options;
    servers.forEach(checkSettings);
    // `a-b` and `a_b` would give the same names to their tools.
    const names = servers.map(({ name }) => name.replaceAll("-", "_").toLowerCase());
    if (new Set(names).size !== names.length) {
      throw new ToolError("ERR_MCP_SETTINGS", "two MCP servers have the same name", "none");
    }
    this.#options = options;
    this.#servers = servers.map((settings) => {
      const place: ConnectionPlace = {
        project: contract.project.root,
        homes,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        mayStart: async (isAgain, signal) => {
          const decision = await this.#mayStart(settings, isAgain, signal);
          if (decision.allow) server.hasBegun = true;
          return decision;
        },
      };
      const server: Server = {
        connection: new McpConnection(settings, place, (listed) => {
          const { tools, refused } = toolsOf(server.connection, listed);
          server.refused = refused;
          if (!this.#closed) options.registry.replace(sourceOf(settings.name), tools);
        }),
        refused: [],
        problem: null,
        hasBegun: false,
        off: false,
      };
      return server;
    });
  }

  /** Starts all of them side by side. One that fails is named in its status, and the others work without it. */
  async start(signal: AbortSignal): Promise<readonly ServerStatus[]> {
    await Promise.all(
      this.#servers.map(async (server) => {
        if (server.off) return;
        try {
          await this.#start(server, signal);
          server.problem = null;
        } catch (error) {
          server.problem = `${codeIn(error)}: ${wordsOf(error)}`;
        }
      }),
    );
    return this.status();
  }

  async #start(server: Server, signal: AbortSignal): Promise<void> {
    const { connection } = server;
    if (server.off) {
      throw new ToolError("ERR_MCP_OFF", "it is off for this run. Switch it on first", "none");
    }
    if (!this.#options.contract.tool_classes.includes("mcp")) {
      throw new ToolError(
        "ERR_TOOL_UNAVAILABLE",
        "the contract of this run has no MCP tools",
        "none",
      );
    }
    await connection.open(signal);
  }

  async #mayStart(
    settings: ServerSettings,
    isAgain: boolean,
    signal: AbortSignal,
  ): Promise<Decision> {
    const about = { tool: sourceOf(settings.name), request: requestFor(settings) };
    if (settings.kind === "stdio") {
      const folder = this.#options.contract.project.root;
      const summaryFor = (isAllowed: boolean) => startOf(settings, folder, isAgain, isAllowed);
      return mayStartOutside(this.#options, { ...about, summaryFor }, signal);
    }
    // The same address again. Nothing of it is here, so nothing can have changed here.
    if (isAgain) return { allow: true };
    const summary = `Connect to the MCP server ${settings.name}: ${settings.url}`;
    return mayHappen(this.#options, { ...about, summary }, signal);
  }

  status(): readonly ServerStatus[] {
    return this.#servers.map((server) => {
      const { connection, refused, problem, hasBegun, off } = server;
      const { name } = connection.settings;
      const tools = this.#options.registry.of(sourceOf(name)).map((tool) => tool.name);
      const state = this.#closed
        ? "closed"
        : off
          ? "off"
          : connection.isOpen
            ? "ready"
            : problem !== null
              ? "failed"
              : hasBegun
                ? "idle"
                : "waiting";
      const offers = {
        resources: connection.offers("resources"),
        prompts: connection.offers("prompts"),
      };
      return {
        name,
        state,
        tools,
        refused,
        problem: problem ?? connection.trouble,
        on: !off,
        offers,
      };
    });
  }

  /**
   * Switches a server on or off for this run. Off: it is ended, its tools leave the shelf, and nothing is asked of it. On: it is
   * started again, which asks again, as every start does.
   */
  async setOn(
    name: string,
    on: boolean,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Outcome> {
    const server = this.#find(name);
    if (server === undefined) return unknownServer(name);
    if (!on) {
      server.off = true;
      this.#options.registry.remove(sourceOf(name));
      await server.connection.pause();
      return { ok: true, text: `${name} is off for this run`, effect: "none" };
    }
    server.off = false;
    try {
      await this.#start(server, signal);
      server.problem = null;
    } catch (error) {
      server.problem = `${codeIn(error)}: ${wordsOf(error)}`;
      return { ok: false, code: codeIn(error), text: `${name}: ${wordsOf(error)}`, effect: "none" };
    }
    return { ok: true, text: `${name} is on for this run`, effect: "none" };
  }

  /** Whether a server answers, asked now. The answer is not a tool and changes nothing on the server. */
  check(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, null, signal, async (connection) => {
      const end = await connection.ping(signal);
      if (end.kind === "failed") return failed(end, connection, false);
      return { ok: true, text: `${name} answers`, effect: "none" };
    });
  }

  /** Begins a server again after it has ended. It is asked for again, as every start is. */
  async again(name: string, signal: AbortSignal): Promise<Outcome> {
    const server = this.#find(name);
    if (server === undefined) return unknownServer(name);
    if (server.off) {
      return {
        ok: false,
        code: "ERR_MCP_OFF",
        text: `${name} is off for this run. Switch it on first`,
        effect: "none",
      };
    }
    server.connection.begin();
    try {
      await this.#start(server, signal);
      server.problem = null;
    } catch (error) {
      server.problem = `${codeIn(error)}: ${wordsOf(error)}`;
      return { ok: false, code: codeIn(error), text: `${name}: ${wordsOf(error)}`, effect: "none" };
    }
    return { ok: true, text: `${name} is ready again`, effect: "none" };
  }

  #find(name: string): Server | undefined {
    return this.#servers.find(({ connection }) => connection.settings.name === name);
  }

  /**
   * The resources of a server that offers them, one line each. Asked for only when somebody asks, so that no request to a model
   * grows by them. Nothing here is a tool, and nothing is shown to a model.
   */
  resources(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#reading(name, "resources", signal, async (connection) => {
      const end = await connection.exchange(
        (client, options) => client.listResources(options),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      return {
        ok: true,
        text: listing(end.result.map(resourceLine), "no resources"),
        effect: "none",
      };
    });
  }

  /** The text of one resource, as text from outside: marked, bounded, and without credentials. Changes nothing on the server. */
  readResource(name: string, uri: string, signal: AbortSignal): Promise<Outcome> {
    return this.#reading(name, "resources", signal, async (connection) => {
      const end = await connection.exchange(
        (client, options) => client.readResource(uri, options),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      const body = contentsText(end.result.contents);
      const text = fromOutside(
        name,
        `resource ${oneLine(uri, LINE)}`,
        body,
        connection.limits.outputBytes,
      );
      return { ok: true, text, effect: "none" };
    });
  }

  /** The prompts of a server that offers them, one line each, with the arguments that they take. */
  prompts(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#reading(name, "prompts", signal, async (connection) => {
      const end = await connection.exchange(
        (client, options) =>
          client.request<{ prompts: ListedPrompt[] }>("prompts/list", {}, options),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      const lines = end.result.prompts.map(promptLine);
      return { ok: true, text: listing(lines, "no prompts"), effect: "none" };
    });
  }

  /**
   * The messages of a prompt that a person starts, with its arguments. The arguments are text. A missing one is for the
   * server to refuse.
   */
  prompt(
    name: string,
    prompt: string,
    args: { readonly [argument: string]: string },
    signal: AbortSignal,
  ): Promise<Outcome> {
    return this.#reading(name, "prompts", signal, async (connection) => {
      const end = await connection.exchange(
        (client, options) =>
          client.request<{ messages: ListedMessage[] }>(
            "prompts/get",
            { name: prompt, arguments: { ...args } },
            options,
          ),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      const body = messagesText(end.result.messages);
      const text = fromOutside(
        name,
        `prompt ${oneLine(prompt, 100)}`,
        body,
        connection.limits.outputBytes,
      );
      return { ok: true, text, effect: "none" };
    });
  }

  /** Starts the server if it is needed, then does the work. With `kind`, only when the server offers that. */
  #reading(
    name: string,
    kind: "resources" | "prompts",
    signal: AbortSignal,
    work: (connection: McpConnection) => Promise<Outcome>,
  ): Promise<Outcome> {
    return this.#attend(name, kind, signal, work);
  }

  async #attend(
    name: string,
    kind: "resources" | "prompts" | null,
    signal: AbortSignal,
    work: (connection: McpConnection) => Promise<Outcome>,
  ): Promise<Outcome> {
    const server = this.#find(name);
    if (server === undefined) return unknownServer(name);
    try {
      await this.#start(server, signal);
      server.problem = null;
    } catch (error) {
      server.problem = `${codeIn(error)}: ${wordsOf(error)}`;
      return { ok: false, code: codeIn(error), text: `${name}: ${wordsOf(error)}`, effect: "none" };
    }
    if (kind !== null && !server.connection.offers(kind)) {
      return {
        ok: false,
        code: "ERR_MCP_UNOFFERED",
        text: `the server ${name} does not offer ${kind}`,
        effect: "none",
      };
    }
    return work(server.connection);
  }

  /** Ends every server and takes its tools from the shelf. Says for each program whether it has ended. */
  async close(): Promise<ReadonlyMap<string, ProgramEnd | null>> {
    this.#closed = true;
    const ends = await Promise.all(
      this.#servers.map(async ({ connection }) => {
        const end = await connection.close();
        return [connection.settings.name, end] as const;
      }),
    );
    for (const { connection } of this.#servers) {
      this.#options.registry.remove(sourceOf(connection.settings.name));
    }
    return new Map(ends);
  }
}

function unknownServer(name: string): Outcome {
  return {
    ok: false,
    code: "ERR_MCP_UNKNOWN",
    text: `there is no MCP server named ${oneLine(name, 100)}`,
    effect: "none",
  };
}

/** Everything that a person has to know before a program runs with their own rights. */
function startOf(
  { name, command, args = [], env = {} }: ProgramSettings,
  folder: string,
  isAgain: boolean,
  isAllowed: boolean,
): string {
  const added = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [
    `Start the MCP server ${name}${isAgain ? " again," : ""} outside the sandbox:`,
    `${JSON.stringify([command, ...args])} in ${folder}${added.length > 0 ? `, with ${added.join(" ")}` : ""}.`,
    "It can read, change, send and start whatever you can.",
    "This run may have changed files that it uses.",
    isAllowed
      ? "The rules allow the calls of its tools without another question."
      : "Each call of its tools is asked about by itself.",
  ].join(" ");
}

function codeIn(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_MCP_START";
}
