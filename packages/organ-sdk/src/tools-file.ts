/**
 * The tools of a tool pack, as its `tools.json` says them (plan §12, §10.7; decisions D51 and D55). Each tool has a name, one text
 * of what it does, the schema of its arguments and whether it only reads. A run asks the program with `{tool, args}`, and `args` is
 * an object that fits the schema of `tool`. The rules are the ones that the harness applies to every tool it admits. The kit does not
 * know which tools the program has, so it compares names only inside the pack. The harness gives a grown tool a name with the ID of
 * its part, so two parts cannot meet in one run.
 */
import { MAX_TOOL_DESCRIPTION, parseStrict, schemaProblem, TOOL_NAME } from "@harness/protocol";
import type { PluginCases } from "./cases.ts";
import { OrganError } from "./errors.ts";

export const TOOLS_FILE = "tools.json";
/** A pack has a few tools. A longer list is one that nobody can read, so it is refused. */
export const MOST_TOOLS = 32;
const MOST_BYTES = 64 * 1024;
const FIELDS = ["name", "description", "input_schema", "reads_only"];

export interface PackTool {
  readonly name: string;
  readonly description: string;
  readonly input_schema: Record<string, unknown>;
  readonly reads_only: boolean;
}

/** The tools of a pack, in the order of its file. Throws `ERR_TOOLS` with the reason, which names a rule and never a value of the file. */
export function readTools(
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): PackTool[] {
  const file = files.find((one) => one.path === TOOLS_FILE);
  if (file === undefined) throw new OrganError("ERR_TOOLS", `a tool pack needs a ${TOOLS_FILE}`);
  let parsed: unknown;
  try {
    parsed = parseStrict(new TextDecoder().decode(file.bytes), MOST_BYTES);
  } catch {
    throw new OrganError("ERR_TOOLS", `${TOOLS_FILE} is not a strict JSON list`);
  }
  if (!Array.isArray(parsed)) throw new OrganError("ERR_TOOLS", `${TOOLS_FILE} must be a list`);
  if (parsed.length === 0) throw new OrganError("ERR_TOOLS", "a tool pack has at least one tool");
  if (parsed.length > MOST_TOOLS)
    throw new OrganError("ERR_TOOLS", `a tool pack has at most ${MOST_TOOLS} tools`);
  const seen = new Set<string>();
  return parsed.map((item, index) => {
    const tool = toolOf(item, index);
    if (seen.has(tool.name))
      throw new OrganError("ERR_TOOLS", `the tool ${tool.name} is in the list twice`);
    seen.add(tool.name);
    return tool;
  });
}

function toolOf(item: unknown, index: number): PackTool {
  const place = `tool ${index + 1} of ${TOOLS_FILE}`;
  if (typeof item !== "object" || item === null || Array.isArray(item))
    throw new OrganError("ERR_TOOLS", `${place} must be an object`);
  const value = item as Record<string, unknown>;
  if (Object.keys(value).some((key) => !FIELDS.includes(key)))
    throw new OrganError("ERR_TOOLS", `${place} has a member that is unknown`);
  const missing = FIELDS.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) throw new OrganError("ERR_TOOLS", `${place} is missing ${missing[0]}`);
  const { name, description, input_schema: schema, reads_only: readsOnly } = value;
  if (typeof name !== "string" || !TOOL_NAME.test(name))
    throw new OrganError("ERR_TOOLS", `${place} has a name that no provider takes`);
  if (typeof description !== "string" || description.trim() === "")
    throw new OrganError("ERR_TOOLS", `${place} has no description`);
  if (description.length > MAX_TOOL_DESCRIPTION)
    throw new OrganError("ERR_TOOLS", `${place} has a description that is too long`);
  const why = schemaProblem(schema);
  if (why !== null) throw new OrganError("ERR_TOOLS", `${place} ${why}`);
  if (typeof readsOnly !== "boolean")
    throw new OrganError("ERR_TOOLS", `${place} must say reads_only as true or false`);
  return {
    name,
    description,
    input_schema: schema as Record<string, unknown>,
    reads_only: readsOnly,
  };
}

/** The names of the tools that no positive case calls. Every tool needs one case that the program must answer. */
export function uncovered(tools: readonly PackTool[], cases: PluginCases): string[] {
  const called = new Set(cases.positive.map(({ input }) => toolNameOf(input)));
  return tools.map(({ name }) => name).filter((name) => !called.has(name));
}

function toolNameOf(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { tool } = input as { tool?: unknown };
  return typeof tool === "string" ? tool : null;
}
