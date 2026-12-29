/**
 * MCP servers that a project or another program has set up (plan §7.7). A server is a program of somebody else: here it is
 * only described. It starts when the kernel allows it, like every program. Credentials are left out, and their names are told.
 */
import { isSecretName, type ServerSettings, settingsFrom } from "@harness/mcp";
import { hasGap, looksRandom, withoutCredentials } from "./credentials.ts";
import type { ProjectSetup } from "./project.ts";
import type { Note, Source } from "./source.ts";

export interface FoundServer {
  readonly settings: ServerSettings;
  /** The file that names it. */
  readonly path: string;
  /** Variables and headers with a credential, which it will not get. */
  readonly without: readonly string[];
}

/** The files of a project, and the member that holds the servers. */
export const SERVER_FILES: readonly (readonly [string, string])[] = [
  [".mcp.json", "mcpServers"],
  [".cursor/mcp.json", "mcpServers"],
  [".vscode/mcp.json", "servers"],
];
type Members = { readonly [name: string]: unknown };

/** What a reader has to know of the files with servers alone: which one is left out, and why. No value of a credential is among it. */
export const serverNotes = (notes: readonly Note[], files: readonly string[]): readonly Note[] =>
  notes.filter(({ path }) => files.some((file) => path === file || path.startsWith(`${file} (`)));

/**
 * The servers of a run. One of the person hides a server of the project with the same name, also when theirs cannot be read: its rules and its yes were
 * said about their server, and the kernel finds its name in their file. One that they have switched off hides nobody.
 */
export function serversTogether(
  own: Pick<ProjectSetup, "servers" | "unread">,
  project: Pick<ProjectSetup, "servers">,
): readonly FoundServer[] {
  const mine = new Set([
    ...own.servers.map(({ settings }) => settings.name),
    ...(own.unread ?? []),
  ]);
  return [...own.servers, ...project.servers.filter(({ settings }) => !mine.has(settings.name))];
}

/**
 * `isOwn`: the file is the one of the person in the app folder. Only there a server can name one of their stored keys. `unread` gets the names of those
 * that are left out for what stands in their entry.
 */
export async function serversOf(
  source: Source,
  files: readonly (readonly [string, string])[] = SERVER_FILES,
  variables: Readonly<Record<string, string>> = {},
  isOwn = false,
  unread: string[] = [],
): Promise<FoundServer[]> {
  const found = new Map<string, FoundServer>();
  for (const [path, member] of files) {
    const file = await source.text(path);
    if (file === null) continue;
    const entries = entriesIn(file.text, member);
    if (entries === null) {
      source.note(path, "it is no JSON that can be read, so its servers are left out");
      continue;
    }
    for (const [name, entry] of Object.entries(entries)) {
      const told = source.notes.length;
      const server = serverFrom(source, path, name, entry, variables, isOwn);
      if (server === null) {
        // One that is switched off is no trouble, and nothing is said about it.
        if (source.notes.length > told) unread.push(name);
        continue;
      }
      const other = found.get(name);
      if (other === undefined) found.set(name, server);
      else if (JSON.stringify(other.settings) !== JSON.stringify(server.settings))
        source.note(path, `the server ${name} is taken from ${other.path}`);
    }
  }
  return [...found.values()];
}

/** Editors allow comments and commas at the end in such files. */
function entriesIn(text: string, member: string): Members | null {
  const plain = text.replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\/|,(?=\s*[}\]])/g,
    (_all, words: string | undefined) => words ?? "",
  );
  try {
    const all = members(JSON.parse(plain));
    return members(all[member] ?? {});
  } catch {
    // intentionally ignored: null says it, and the caller writes the note
    return null;
  }
}

const members = (value: unknown): Members =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Members) : {};

/** One server that a person has written down. What a file would lose without a word, such as a credential, is a refusal here. */
export function serverOf(name: string, entry: Members): ServerSettings {
  const notes: string[] = [];
  const source = { note: (_path: string, text: string) => notes.push(text) };
  const found = serverFrom(source, name, name, entry, {}, true);
  if (found !== null && notes.length === 0) return found.settings;
  const why =
    found === null
      ? (notes[0] ?? "it names no program and no address, or it is switched off")
      : `${found.without.join(", ")} looks like a credential. This file is plain text, so a key does not belong here`;
  throw Object.assign(new Error(`the server ${JSON.stringify(name)}: ${why}`), {
    code: "ERR_MCP_SETTINGS",
  });
}

function serverFrom(
  source: Pick<Source, "note">,
  path: string,
  name: string,
  entry: unknown,
  variables: Readonly<Record<string, string>>,
  isOwn: boolean,
): FoundServer | null {
  const without: string[] = [];
  const unknown = new Set<string>();
  const filled = fill(entry, variables, unknown);
  const { env, headers, type, key, keys, ...rest } = members(filled);
  const where = `${path} (${name})`;
  if ((key !== undefined || keys !== undefined) && !isOwn) {
    source.note(
      where,
      "it names a key of yours, and only your own file (config/mcp.json) can do that. Without its key it means something else, so it is left out",
    );
    return null;
  }
  const kept = (all: unknown): Members =>
    Object.fromEntries(
      Object.entries(members(all)).filter(([key, value]) => {
        const isSecret =
          isSecretName(key) ||
          (typeof value === "string" && (isCredential(value) || isCredential(`${key}=${value}`)));
        const isOpen = typeof value === "string" && UNKNOWN.test(value);
        if (isSecret || isOpen) without.push(key);
        return !isSecret && !isOpen;
      }),
    );
  const clean = {
    ...rest,
    ...(type === undefined ? {} : { type }),
    ...(env === undefined ? {} : { env: kept(env) }),
    ...(headers === undefined ? {} : { headers: kept(headers) }),
    ...(key === undefined ? {} : { key }),
    ...(keys === undefined ? {} : { keys }),
  };
  const open = [...unknown].filter((variable) => JSON.stringify(clean).includes(`\${${variable}}`));
  if (open.length > 0) {
    source.note(where, `it needs ${open.join(", ")}, and no value is known here`);
    return null;
  }
  if (isCredential(JSON.stringify(rest))) {
    source.note(
      where,
      "a credential stands in its command or address. Without it the server means something else, so it is left out",
    );
    return null;
  }
  try {
    const settings = settingsFrom(name, clean);
    if (settings === null) return null;
    if (without.length > 0)
      source.note(where, `${without.join(", ")} was left out. Credentials are never imported`);
    return { settings, path, without };
  } catch (error) {
    source.note(where, error instanceof Error ? error.message : String(error));
    return null;
  }
}

const UNKNOWN = /\$\{[^}]*\}/;
/** Its file was read without the credentials that have a form, and this finds the rest. In settings nothing else looks random. */
const isCredential = (text: string): boolean =>
  hasGap(text) || looksRandom(text) || withoutCredentials(text).lines.length > 0;

/** `${NAME}` and `${NAME:-value}` with the variables that are known here. The environment of the person is none of them. */
function fill(
  value: unknown,
  variables: Readonly<Record<string, string>>,
  unknown: Set<string>,
): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{([^}]*?)(?::-([^}]*))?\}/g, (all, name: string, other?: string) => {
      const known = variables[name] ?? other;
      if (known === undefined) unknown.add(name);
      return known ?? all;
    });
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, variables, unknown));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, fill(item, variables, unknown)]),
  );
}
