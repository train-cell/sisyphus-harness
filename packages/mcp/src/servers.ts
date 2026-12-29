/**
 * All servers of a run (plan H4). Each one is started only after the kernel, or somebody whom it asks, has said yes to it.
 * Its tools go on the shelf, and when it changes them the shelf changes: what the model was sent before stays as it is.
 */
import {
  byForm,
  type Decision,
  type Judges,
  mayHappen,
  mayStartOutside,
  mayStartWithKeys,
  type Outcome,
  oneLine,
  ToolError,
  type ToolRegistry,
} from "@harness/tools";
import { type ConnectionPlace, McpConnection } from "./connection.ts";
import { wordsOf } from "./errors.ts";
import type { HeldPrograms } from "./held.ts";
import type { Fetch } from "./http.ts";
import { argumentsOf } from "./mentions.ts";
import { npxSentence, npxWord } from "./npx.ts";
import type { ProgramEnd } from "./program.ts";
import {
  allPrompts,
  contentsText,
  fromOutside,
  LINE,
  type ListedPrompt,
  listing,
  messagesText,
  promptLine,
  promptOf,
  resourceLine,
  type ServerSkill,
  skillLine,
  skillsIn,
  startedText,
} from "./reading.ts";
import {
  checkSettings,
  type HttpSettings,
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
  /** Servers that are off from the beginning. The person can switch one on while the run works. */
  readonly off?: readonly string[];
  /**
   * The way to a server with an address when it is not the direct one: the kernel carries the messages where the person has signed in, or has
   * named a key.
   */
  readonly wayTo?: (settings: HttpSettings) => Promise<Fetch | null>;
  /** How a message leaves this program where the person has not signed in. Absent: directly. */
  readonly send?: Fetch;
  /** The kernel, where a program gets a stored key. */
  readonly held?: HeldPrograms;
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
  /** The person has said yes to it with their sign-in. */
  asPerson: boolean;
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
    const { wayTo = async () => null } = options;
    this.#servers = servers.map((settings) => {
      const place: ConnectionPlace = {
        project: contract.project.root,
        homes,
        ...(options.send === undefined ? {} : { send: options.send }),
        ...(options.held === undefined ? {} : { held: options.held }),
        ...(options.wayTo === undefined || settings.kind !== "http"
          ? {}
          : { wayTo: () => wayTo(settings) }),
        mayStart: async (start, signal) => {
          // The person has said yes to a server that did not know who asks. With their sign-in it does what they may do there.
          const isAgain = start.isAgain && (server.asPerson || !start.isSignedIn);
          const decision = await this.#mayStart(settings, { ...start, isAgain }, signal);
          if (!decision.allow) return decision;
          server.hasBegun = true;
          server.asPerson ||= start.isSignedIn;
          return decision;
        },
      };
      const server: Server = {
        connection: new McpConnection(settings, place, (listed) => {
          const { tools, refused } = toolsOf(server.connection, listed);
          server.refused = refused;
          if (!this.#closed && !server.off)
            options.registry.replace(sourceOf(settings.name), tools);
        }),
        refused: [],
        problem: null,
        hasBegun: false,
        asPerson: false,
        off: false,
      };
      if (options.off?.includes(settings.name) === true) {
        server.off = true;
        void server.connection.switchOff();
      }
      return server;
    });
  }

  /** Starts all of them side by side. One that fails is named in its status, and the others work without it. */
  async start(signal: AbortSignal): Promise<readonly ServerStatus[]> {
    await Promise.all(
      this.#servers.map(async (server) => {
        if (!server.off) await this.#begin(server, signal);
      }),
    );
    return this.status();
  }

  async #start(server: Server, signal: AbortSignal): Promise<void> {
    const { connection } = server;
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
    { isAgain, isSignedIn }: { readonly isAgain: boolean; readonly isSignedIn: boolean },
    signal: AbortSignal,
  ): Promise<Decision> {
    const about = { tool: sourceOf(settings.name), request: requestFor(settings) };
    if (settings.kind === "stdio" && settings.keys !== undefined) {
      const { command, args = [], keys } = settings;
      const names = Object.entries(keys).map(
        ([variable, key]) => `your key "${key}" as ${variable}`,
      );
      const summary = `Start the program of the MCP server "${settings.name}" outside of the sandbox, with ${names.join(" and ")}: ${JSON.stringify([command, ...args])}`;
      return mayStartWithKeys(this.#options, { ...about, summary }, signal);
    }
    if (settings.kind === "stdio") {
      const folder = this.#options.contract.project.root;
      const summaryFor = (isAllowed: boolean) => startOf(settings, folder, isAgain, isAllowed);
      return mayStartOutside(this.#options, { ...about, summaryFor }, signal);
    }
    // The same address again. Nothing of it is here, so nothing can have changed here.
    if (isAgain) return { allow: true };
    const { key, name, url } = settings;
    const how =
      key === undefined
        ? isSignedIn
          ? " with your sign-in"
          : ""
        : ` with your key ${JSON.stringify(key.name)} in the header ${key.header ?? "Authorization"}`;
    const summary = `Connect to the MCP server ${name}${how}: ${url}`;
    // Where a key goes is only for the person to say, and for no other model.
    const whom = key === undefined ? undefined : "person";
    return mayHappen(this.#options, { ...about, summary }, signal, whom);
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
   * Switches a server on or off for this run. Off: it is ended, its tools leave the shelf, and nothing is asked of it, not even what was
   * asked for before. On: it is started again, which asks again, as every start does.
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
      server.problem = null;
      this.#options.registry.remove(sourceOf(name));
      await server.connection.switchOff();
      return { ok: true, text: `${name} is off for this run`, effect: "none" };
    }
    server.off = false;
    server.connection.switchOn();
    return (
      (await this.#begin(server, signal)) ?? {
        ok: true,
        text: `${name} is on for this run`,
        effect: "none",
      }
    );
  }

  /** Whether a server answers, asked now. The answer is not a tool and changes nothing on the server. */
  check(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, null, signal, async (connection) => {
      const end = await connection.ping(signal);
      if (end.kind === "failed") return failed(end, connection, false);
      return { ok: true, text: `${name} answers`, effect: "none" };
    });
  }

  /** Connects to a server anew, whether it is there or has ended. It is asked for again, as every start is. */
  async again(name: string, signal: AbortSignal): Promise<Outcome> {
    const server = this.#find(name);
    if (server === undefined) return unknownServer(name);
    if (server.off)
      return refused("ERR_MCP_OFF", `${name} is off for this run. Switch it on first`);
    await server.connection.anew();
    return (
      (await this.#begin(server, signal)) ?? {
        ok: true,
        text: `${name} is ready again`,
        effect: "none",
      }
    );
  }

  /** Starts a server unless it is there. Says why it did not start, or null. */
  async #begin(server: Server, signal: AbortSignal): Promise<Outcome | null> {
    try {
      await this.#start(server, signal);
      server.problem = null;
      return null;
    } catch (error) {
      const [code, words] = [codeIn(error), wordsOf(error)];
      // Off is what the person wanted, and no problem of the server.
      server.problem = server.off ? null : `${code}: ${words}`;
      const { name } = server.connection.settings;
      return { ok: false, code, text: `${name}: ${words}`, effect: "none" };
    }
  }

  #find(name: string): Server | undefined {
    return this.#servers.find(({ connection }) => connection.settings.name === name);
  }

  /**
   * The resources of a server that offers them, one line each. Asked for only when somebody asks, so that no request to a model
   * grows by them. Nothing here is a tool, and nothing is shown to a model.
   */
  resources(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, "resources", signal, async (connection) => {
      const end = await connection.exchange(
        (client, options) => client.listResources(options),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      return {
        ok: true,
        text: listing(
          end.result.map((item) => resourceLine(name, item)),
          "no resources",
        ),
        effect: "none",
      };
    });
  }

  /** The text of one resource, as text from outside: marked, bounded, and without credentials. Changes nothing on the server. */
  readResource(name: string, uri: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, "resources", signal, async (connection) => {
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

  /**
   * What a person can start at a server by its name: its prompts, and the skills that it keeps as resources, one line each. The text is empty
   * when there are none.
   */
  starts(name: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, null, signal, async (connection) => {
      const prompts = await promptsOf(connection, signal);
      if (!Array.isArray(prompts)) return prompts;
      const skills = await skillsOf(connection, signal);
      if (!Array.isArray(skills)) return skills;
      const lines = [
        ...prompts.map((item) => promptLine(name, item)),
        ...skills.map((item) => skillLine(name, item)),
      ];
      return { ok: true, text: listing(lines, ""), effect: "none" };
    });
  }

  /**
   * The words of the server for what a person has started by its name: a prompt, or a skill when no prompt has that name. The words that came
   * with it are the arguments of a prompt. For a skill they stay what they are: a message of the person.
   */
  begin(name: string, thing: string, words: string, signal: AbortSignal): Promise<Outcome> {
    return this.#attend(name, null, signal, async (connection) => {
      const say = (what: string, body: string): Outcome => {
        const { outputBytes } = connection.limits;
        const text = startedText(name, `${what} ${oneLine(thing, 100)}`, body, outputBytes);
        return { ok: true, text, effect: "none" };
      };
      const prompts = await promptsOf(connection, signal);
      if (!Array.isArray(prompts)) return prompts;
      const prompt = prompts.find((item) => item.name === thing);
      if (prompt !== undefined) {
        const fitted = argumentsOf(prompt, words);
        if (!fitted.fits) return refused("ERR_MCP_WORDS", oneLine(byForm(fitted.why), LINE));
        const end = await connection.exchange(
          (client, options) => promptOf(client, thing, fitted.args, options),
          signal,
        );
        if (end.kind === "failed") return failed(end, connection, false);
        return say("prompt", messagesText(end.result));
      }
      const skills = await skillsOf(connection, signal);
      if (!Array.isArray(skills)) return skills;
      const skill = skills.find((item) => item.name === thing);
      if (skill === undefined)
        return refused(
          "ERR_MCP_UNOFFERED",
          `the server ${name} has no prompt and no skill ${oneLine(thing, 100)}`,
        );
      const end = await connection.exchange(
        (client, options) => client.readResource(skill.uri, options),
        signal,
      );
      if (end.kind === "failed") return failed(end, connection, false);
      return say("skill", contentsText(end.result.contents));
    });
  }

  /** Starts the server if it is needed, then does the work. With `kind`, only when the server offers that. */
  async #attend(
    name: string,
    kind: "resources" | null,
    signal: AbortSignal,
    work: (connection: McpConnection) => Promise<Outcome>,
  ): Promise<Outcome> {
    const server = this.#find(name);
    if (server === undefined) return unknownServer(name);
    const problem = await this.#begin(server, signal);
    if (problem !== null) return problem;
    if (kind !== null && !server.connection.offers(kind))
      return refused("ERR_MCP_UNOFFERED", `the server ${name} does not offer ${kind}`);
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

const refused = (code: string, text: string): Outcome => ({
  ...{ ok: false, code, text },
  effect: "none",
});

const unknownServer = (name: string): Outcome =>
  refused("ERR_MCP_UNKNOWN", `there is no MCP server named ${oneLine(name, 100)}`);

/** Every prompt of a server. None when it says that it has none, and an outcome when it could not say it. */
async function promptsOf(
  connection: McpConnection,
  signal: AbortSignal,
): Promise<ListedPrompt[] | Outcome> {
  if (!connection.offers("prompts")) return [];
  const end = await connection.exchange(allPrompts, signal);
  return end.kind === "failed" ? failed(end, connection, false) : end.result;
}

async function skillsOf(
  connection: McpConnection,
  signal: AbortSignal,
): Promise<ServerSkill[] | Outcome> {
  if (!connection.offers("resources")) return [];
  const end = await connection.exchange((client, options) => client.listResources(options), signal);
  return end.kind === "failed" ? failed(end, connection, false) : skillsIn(end.result);
}

/** Everything that a person has to know before a program runs with their own rights. */
function startOf(
  settings: ProgramSettings,
  folder: string,
  isAgain: boolean,
  isAllowed: boolean,
): string {
  const { name, command, args = [], env = {} } = settings;
  const npx = npxWord(settings, folder);
  const added = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [
    `Start the MCP server ${name}${isAgain ? " again," : ""} outside the sandbox:`,
    `${JSON.stringify([command, ...args])} in ${folder}${added.length > 0 ? `, with ${added.join(" ")}` : ""}.`,
    "It can read, change, send and start whatever you can.",
    "This run may have changed files that it uses.",
    ...(npx === null ? [] : [npxSentence(npx)]),
    isAllowed
      ? "The rules allow the calls of its tools without another question."
      : "Each call of its tools is asked about by itself.",
  ].join(" ");
}

function codeIn(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_MCP_START";
}
