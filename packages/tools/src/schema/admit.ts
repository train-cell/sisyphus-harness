/**
 * Whether a tool may enter the registry (plan H4: "Validate tool schemas, source, permissions, deadlines and output limits
 * before use"). The rules of a name, a description and a schema are the protocol's, so the kit of plugins judges them the same way.
 */
import { MAX_TOOL_DESCRIPTION, schemaProblem, TOOL_NAME } from "@harness/protocol";
import { CORE, CORE_TOOLS } from "../core/names.ts";
import { ToolError } from "../errors.ts";
import type { Tool } from "../tool.ts";

const SOURCE = /^[a-z][a-z0-9_]*(:[A-Za-z0-9_-]{1,64})?$/;

/** Throws `ERR_TOOL_INVALID` with the reason. */
export function admit(tool: Tool): void {
  const refuse = (why: string): never => {
    throw new ToolError("ERR_TOOL_INVALID", `the tool ${shown(tool.name)} ${why}`, "none");
  };
  if (!TOOL_NAME.test(tool.name)) refuse("has a name that no provider takes");
  if (!SOURCE.test(tool.source)) refuse("does not say who made it");
  if (tool.source !== CORE && CORE_TOOLS.includes(tool.name))
    refuse("has the name of a direct tool");
  if (tool.description.trim() === "") refuse("has no description");
  if (tool.description.length > MAX_TOOL_DESCRIPTION) refuse("has a description that is too long");
  const why = schemaProblem(tool.parameters);
  if (why !== null) refuse(why);
  for (const [name, value] of Object.entries(tool.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value <= 0) refuse(`has no usable limit ${name}`);
  }
}

/** A name of a stranger for a message: short, and nothing in it that a terminal obeys. */
export function shown(name: string): string {
  return JSON.stringify([...name].slice(0, 80).join(""));
}
