/**
 * The tools of a server as tools of the harness (plan H4). The server names a tool, describes it and gives its schema. What
 * the tool may do, how long it may take and whether it changes something is decided here, from the settings of the user.
 */
import {
  createMcpToolName,
  type Tool as ListedTool,
  normalizeMcpInputSchema,
  type ProgressNotification,
} from "@earendil-works/pi-mcp";
import {
  type Outcome,
  oneLine,
  type Progress,
  type Schema,
  schemaProblem,
  type Tool,
  visible,
} from "@harness/tools";
import type { CallEnd, McpConnection } from "./connection.ts";
import { outcomeOf } from "./content.ts";
import type { ProgramEnd } from "./program.ts";
import { requestFor } from "./settings.ts";

/** The kind of the effect of a call that may change something. */
export const MCP_CALL = "mcp_call";
const MAX_DESCRIPTION = 4_000;
/** Far more than anybody is shown, so that no credential is cut in two before it is taken out. */
const MAX_PROGRESS = 10_000;
/**
 * Values that are longer or deeper are not shown to the kernel: it reads 64 levels of a whole message, and one that it cannot read ends the connection
 * of the run. Then no rule of the person allows the call, and one that refuses or asks is a question.
 */
const MOST_VALUES = 64 << 10;
const MOST_LEVELS = 32;
/** The start of a server that has to be started again, and its end after a cancel. */
const AROUND_MS = 60_000;

export interface Refused {
  readonly tool: string;
  readonly why: string;
}

export interface ServerTools {
  readonly tools: readonly Tool[];
  /** Tools of the list that cannot be used, and why. */
  readonly refused: readonly Refused[];
}

export function sourceOf(server: string): string {
  return `mcp:${server}`;
}

export function toolsOf(connection: McpConnection, listed: readonly ListedTool[]): ServerTools {
  const { settings, limits } = connection;
  const wanted = settings.tools;
  const tools = new Map<string, Tool>();
  const refused: Refused[] = [];
  const refuse = (name: string, why: string) => refused.push({ tool: oneLine(name, 100), why });
  const mine = listed.filter((item) => wanted === undefined || wanted.includes(item.name));
  for (const item of mine.slice(0, limits.tools)) {
    const parameters = normalizeMcpInputSchema(item.inputSchema);
    const why =
      schemaProblem(parameters) ??
      (item.outputSchema === undefined
        ? null
        : schemaProblem({ type: "object", ...item.outputSchema }));
    if (why !== null) {
      refuse(item.name, why);
      continue;
    }
    if (listed.filter((other) => other.name === item.name).length > 1) {
      refuse(item.name, "is in the list twice");
      continue;
    }
    const name = createMcpToolName(settings.name, item.name, (taken) => tools.has(taken));
    tools.set(name, toolOf(connection, item, name, parameters));
  }
  for (const item of mine.slice(limits.tools)) {
    refuse(
      item.name,
      `is beyond the first ${limits.tools} tools. Name the ones you need in the settings`,
    );
  }
  for (const name of wanted ?? []) {
    if (!listed.some((item) => item.name === name))
      refuse(name, "is in the settings, and the server has no such tool");
  }
  return { tools: [...tools.values()], refused };
}

function toolOf(
  connection: McpConnection,
  item: ListedTool,
  name: string,
  parameters: Record<string, unknown>,
): Tool {
  const { settings, limits } = connection;
  // A server may say that a tool only reads. That is its word and no right (`annotations.readOnlyHint`).
  const changes = !(settings.readsOnly ?? []).includes(item.name);
  const words = visible(item.description ?? item.title ?? "").trim();
  return {
    name,
    source: sourceOf(settings.name),
    toolClass: "mcp",
    changes,
    description: [
      ...(words === "" ? `The tool ${oneLine(item.name, 100)} of ${settings.name}.` : words),
    ]
      .slice(0, MAX_DESCRIPTION)
      .join(""),
    parameters,
    limits: { timeoutMs: limits.callMs + AROUND_MS, maxOutputBytes: limits.outputBytes },
    // The rules of the person can be about one value of a call, and only the kernel knows them.
    asks: async (values) => {
      const isShort = Buffer.byteLength(JSON.stringify(values)) <= MOST_VALUES;
      const call = {
        ...{ server: settings.name, name: item.name },
        ...(settings.isOwn === true ? { is_own: true } : {}),
        ...(isShort && isWithin(values, MOST_LEVELS) ? { values } : {}),
      };
      return [{ ...requestFor(settings), tool: call }];
    },
    prepare: async (values) => ({
      summary: `${settings.name}: ${item.name} ${JSON.stringify(values)}`,
      effects: changes
        ? [{ kind: MCP_CALL, target: `${settings.name}/${oneLine(item.name, 200)}` }]
        : [],
      async run({ signal, far }) {
        const end = await connection.call(item.name, values, signal, (said) => {
          const now = progressOf(said);
          if (now !== null) far?.(now);
        });
        if (end.kind === "result")
          return outcomeOf(end.result, item.outputSchema as Schema | undefined);
        return failed(end, connection, changes);
      },
    }),
  };
}

/** Whether lists and members stand in each other at most so many times. */
function isWithin(value: unknown, levels: number): boolean {
  if (typeof value !== "object" || value === null) return true;
  return levels > 0 && Object.values(value).every((item) => isWithin(item, levels - 1));
}

/** A server can say anything here. What is no number says nothing. */
function progressOf({ progress, total, message }: ProgressNotification): Progress | null {
  if (!Number.isFinite(progress) || progress < 0) return null;
  const isKnown = Number.isFinite(total) && Number(total) > 0;
  return {
    done: progress,
    ...(isKnown ? { of: Number(total) } : {}),
    ...(typeof message === "string" ? { text: message.slice(0, MAX_PROGRESS) } : {}),
  };
}

/** What is known after a call without a result. A change that may still happen, or did half, is unknown. */
export function failed(
  { failure, program, notSent }: Extract<CallEnd, { kind: "failed" }>,
  connection: McpConnection,
  changes: boolean,
): Outcome {
  const { name } = connection.settings;
  const open = changes && !notSent ? "unknown" : "none";
  const about = notSent ? "Nothing was sent to it." : endOf(program);
  switch (failure.kind) {
    case "answered":
      return {
        ok: false,
        code: "ERR_MCP_TOOL",
        text: `${name} answers: ${failure.text}`,
        effect: "done",
      };
    case "refused":
      return {
        ok: false,
        code: "ERR_MCP_REFUSED",
        text: `${name}: ${failure.text}`,
        effect: "none",
      };
    case "timeout": {
      const text = `${name} did not answer within ${connection.limits.callMs / 1_000} seconds and was told to stop. ${about}`;
      return { ok: false, code: "ERR_TOOL_TIMEOUT", text, effect: open };
    }
    case "stopped":
      return {
        ok: false,
        code: "ERR_TOOL_STOPPED",
        text: `${name} was told to stop. ${about}`,
        effect: open,
      };
    case "lost": {
      const why = connection.trouble ?? failure.text;
      return { ok: false, code: "ERR_MCP_LOST", text: `${name}: ${why}. ${about}`, effect: open };
    }
  }
}

function endOf(program: ProgramEnd | null): string {
  if (program === null)
    return "It runs elsewhere, so nobody here knows whether it still works on this.";
  if (!program.ended) return "Its program could not be ended and may still work on this.";
  return program.killed ? "Its program was killed." : "Its program has ended.";
}
