/**
 * The part of the context that every request of a session begins with (plan 7.3): the system prompt and the tools, then the
 * files of the project and the notes. It is built once and never rewritten, so the cache of the provider keeps working.
 * The date, the state of git and news about files have no place in it. They are messages (notices.ts).
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "@harness/protocol";
import { ContextError } from "../errors.ts";

/** How the parts are put together. Another way gives other bytes, so it gets another number. */
export const PREFIX_FORMAT = 1;

export interface PrefixTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}

export interface PrefixSource {
  /** The version of the prompt, for example `policy-3.1`. */
  readonly version: string;
  readonly system: string;
  /**
   * The persona of the person, framed already (`framePersona` in the cli). It goes after the system text, which ends with the rules, and
   * before the project files. Absent or empty, the prefix is the same bytes as without it.
   */
  readonly persona?: string;
  /** In the order of the catalog, which is the order in which they are sent. */
  readonly tools?: readonly PrefixTool[];
  readonly projectFiles?: readonly { readonly path: string; readonly text: string }[];
  readonly memory?: readonly { readonly id: string; readonly text: string }[];
}

export interface PrefixPart {
  readonly kind: "tools" | "system" | "persona" | "project_file" | "memory";
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface StablePrefix {
  /** The version of the prompt with the format, for example `policy-3.1/1`. */
  readonly version: string;
  /** The text of the first message. */
  readonly text: string;
  readonly tools: readonly PrefixTool[];
  /** Of the bytes that go before the conversation. */
  readonly sha256: string;
  readonly toolsSha256: string;
  /** In the order in which a provider reads them. */
  readonly parts: readonly PrefixPart[];
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildPrefix(source: PrefixSource): StablePrefix {
  const tools = Object.freeze(structuredClone([...(source.tools ?? [])]));
  const twice = tools.find((tool, at) => tools.findIndex(({ name }) => name === tool.name) !== at);
  if (twice !== undefined) {
    throw new ContextError("ERR_PREFIX_TOOLS", `the tool ${twice.name} is there twice`);
  }
  const toolsText = tools.length === 0 ? "" : canonicalJson(tools);
  // The order in which a folder is read must not change the bytes.
  const files = [...(source.projectFiles ?? [])]
    .sort((a, b) => byName(a.path, b.path))
    .map(({ path, text }) => ["project_file", path, framed("project_file", "path", path, text)]);
  const notes = [...(source.memory ?? [])]
    .sort((a, b) => byName(a.id, b.id))
    .map(({ id, text }) => ["memory", id, framed("memory", "id", id, text)]);
  const after = [...files, ...notes] as [PrefixPart["kind"], string, string][];
  const persona = source.persona ?? "";
  const text = [
    source.system,
    ...(persona === "" ? [] : [persona]),
    ...after.map(([, , part]) => part),
  ].join("\n\n");
  const version = `${source.version}/${PREFIX_FORMAT}`;
  const part = (kind: PrefixPart["kind"], name: string, content: string): PrefixPart => ({
    kind,
    name,
    sha256: sha256(content),
    bytes: Buffer.byteLength(content),
  });
  return Object.freeze({
    version,
    text,
    tools,
    sha256: prefixDigest(toolsText, text),
    toolsSha256: sha256(toolsText),
    parts: Object.freeze([
      ...(toolsText === "" ? [] : [part("tools", `${tools.length} tools`, toolsText)]),
      part("system", source.version, source.system),
      ...(persona === "" ? [] : [part("persona", "persona", persona)]),
      ...after.map(([kind, name, content]) => part(kind, name, content)),
    ]),
  });
}

/** Tools come before the prompt in every dialect. Without tools it is the digest of the text itself. */
export function prefixDigest(toolsText: string, text: string): string {
  return sha256(toolsText === "" ? text : `${toolsText}\u0000${text}`);
}

/** What a file of the project says is text of the project. The frame tells the model where it begins and ends. */
function framed(tag: string, attribute: string, name: string, text: string): string {
  const quoted = name.replace(/[&"<>\n]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  // A text that closes the frame itself would go on as if it were ours.
  const inside = text.replaceAll(`</${tag}>`, `<\\/${tag}>`);
  return `<${tag} ${attribute}="${quoted}">\n${inside}\n</${tag}>`;
}
