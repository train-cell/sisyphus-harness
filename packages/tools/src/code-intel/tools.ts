/**
 * The tools for questions about code (plan §7.5): who has this name, who uses it, what breaks, and a new name everywhere. They
 * are on the shelf, not among the six.
 */
import type { JsonValue } from "@harness/protocol";
import type { Values } from "@harness/runtime";
import { look, request, type Version, versionOf, written } from "../core/file-tools.ts";
import { codeOf, messageOf, ToolError } from "../errors.ts";
import type { EditWatch } from "../files/edit-watch.ts";
import { judgedPlace, type Place, placeOf } from "../files/place.ts";
import { linesOf, readTextFile, type TextFile } from "../files/text-file.ts";
import type { KernelAccess } from "../kernel/access.ts";
import { oneLine } from "../text.ts";
import type { ActionRequest, CallContext, Tool } from "../tool.ts";
import type { CodeAccess, CodeImpact } from "./access.ts";
import type { LanguageServer, Position, TextEdit } from "./language-server.ts";
import { languageOf } from "./languages.ts";
import type { LanguageServers } from "./servers.ts";

export const CODE_SOURCE = "code_intel";
/** It came as JSON. */
const asJson = (value: object): JsonValue => value as unknown as JsonValue;
const MOST_PLACES = 100;
const MOST_FILES = 100;
const PATIENCE_MS = 60_000;
const text = { type: "string", minLength: 1 };
const place = {
  path: text,
  name: text,
  line: { type: "integer", minimum: 1 },
};

export interface CodeToolsOptions {
  readonly kernel: Pick<KernelAccess, "check">;
  readonly code: CodeAccess;
  readonly servers: LanguageServers;
  readonly watch?: EditWatch;
}

export function codeTools(options: CodeToolsOptions): Tool[] {
  return [
    searchTool(options.code),
    impactTool(options.code),
    referencesTool(options),
    renameTool(options),
  ];
}

/** A question about the whole project. The kernel judges each file again that is shown. */
async function wholeProject(_values: Values, { contract }: CallContext) {
  return [request("fs_read", "search", await placeOf(contract.project.root, "."))];
}

function searchTool(code: CodeAccess): Tool {
  return {
    name: "code_search",
    source: CODE_SOURCE,
    toolClass: "search",
    changes: false,
    description:
      "Finds functions, classes and other symbols of the project by a part of their name, with file and line.",
    parameters: {
      type: "object",
      properties: { text, limit: { type: "integer", minimum: 1, maximum: 200 } },
      required: ["text"],
      additionalProperties: false,
    },
    asks: wholeProject,
    prepare: async (values) => ({
      summary: `code_search ${String(values.text)}`,
      effects: [],
      async run({ signal }) {
        const limit = typeof values.limit === "number" ? values.limit : 30;
        const { found, reads } = await code.search(String(values.text), limit, signal);
        const lines = found.map(
          ({ path, line, kind, symbol }) => `${path}:${line} ${kind} ${symbol}`,
        );
        // In a project of another language nothing is found either.
        const none = `no symbol in a file that the index reads has this name. It reads ${reads.join(", ")}`;
        const said = lines.length === 0 ? none : lines.join("\n");
        return { ok: true, text: said, value: asJson({ found }) };
      },
    }),
  };
}

function impactTool(code: CodeAccess): Tool {
  const names = { type: "array", maxItems: 50, items: text };
  return {
    name: "code_impact",
    source: CODE_SOURCE,
    toolClass: "search",
    changes: false,
    description:
      "Says who uses these files or symbols, over one or two hops, and which tests cover them. Use it before you change something that others call. It says when it does not know everything.",
    parameters: {
      type: "object",
      properties: {
        paths: names,
        symbols: names,
        hops: { type: "integer", minimum: 1, maximum: 2 },
      },
      additionalProperties: false,
    },
    asks: wholeProject,
    prepare: async (values) => {
      const list = (value: Values[string] | undefined) =>
        Array.isArray(value) ? value.map(String) : [];
      const about = { paths: list(values.paths), symbols: list(values.symbols) };
      const all = [...about.paths, ...about.symbols];
      if (all.length === 0) throw invalid("name at least one of paths and symbols.");
      return {
        summary: `code_impact ${all.join(", ")}`,
        effects: [],
        async run({ signal }) {
          const found = await code.impact(about, values.hops === 2 ? 2 : 1, signal);
          return { ok: true, text: impactInWords(found), value: asJson(found) };
        },
      };
    },
  };
}

function impactInWords(found: CodeImpact): string {
  const used = (title: string, uses: CodeImpact["callers"]) => {
    const lines = uses.slice(0, MOST_PLACES).map(({ path, line, symbol, hop, is_sure }) => {
      const notes = [...(hop > 1 ? [`hop ${hop}`] : []), ...(is_sure ? [] : ["by name only"])];
      const note = notes.length === 0 ? "" : ` (${notes.join(", ")})`;
      return `${path}:${line} ${symbol === "" ? "top of the file" : symbol}${note}`;
    });
    const more = uses.length - lines.length;
    return [
      uses.length === 0 ? `${title}: none found` : `${title}:`,
      ...lines,
      ...(more > 0 ? [`[and ${more} more]`] : []),
    ];
  };
  const { callers, tests, more_test_files, is_complete, is_cut, gaps, gap_count } = found;
  const files =
    more_test_files.length === 0 ? [] : [`More test files: ${more_test_files.join(", ")}`];
  const places = gaps.slice(0, 5).map(({ path, kind, line }) => `${path}:${line} ${kind}`);
  const doubt = is_complete
    ? []
    : [
        `[Not complete: ${gap_count} places are not understood${is_cut ? ", and the list is cut" : ""}. ${places.join("; ")}. Run all tests that could apply.]`,
      ];
  return [...used("Used by", callers), ...used("Tests", tests), ...files, ...doubt].join("\n");
}

function referencesTool({ code, servers }: CodeToolsOptions): Tool {
  return {
    name: "find_references",
    source: CODE_SOURCE,
    toolClass: "search",
    changes: false,
    description:
      "Lists every use of a name with the help of the language server of the project. path and line say where the name stands; without line it is its first place in the file.",
    parameters: {
      type: "object",
      properties: place,
      required: ["path", "name"],
      additionalProperties: false,
    },
    asks: async (values, { contract }) => [
      request("fs_read", "read", await placeOf(contract.project.root, String(values.path))),
      request("fs_read", "search", await placeOf(contract.project.root, ".")),
    ],
    prepare: async (values, { contract }, asks) => {
      const at = await judgedPlace(contract.project.root, asks[0]?.paths?.[0]);
      return {
        summary: `find_references ${String(values.name)} in ${at.relative}`,
        effects: [],
        async run({ signal }) {
          const file = await fileAt(at);
          const position = positionOf(file, String(values.name), values.line);
          const { places: found, others } = await withServer(servers, file, signal, (server) =>
            server.references({ path: at.relative, position }, { ms: PATIENCE_MS, signal }),
          );
          const byFile = Map.groupBy(found.slice(0, MOST_PLACES), ({ path }) => path);
          const lines: string[] = [];
          for (const [path, places] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const numbers = [...new Set(places.map(({ span }) => span.start.line + 1))].sort(
              (a, b) => a - b,
            );
            lines.push(...(await shownLines(code, path, numbers, signal)));
          }
          const more = found.length - MOST_PLACES;
          if (more > 0) lines.push(`[and ${more} more]`);
          if (others > 0) {
            const are = others === 1 ? "place is" : "places are";
            lines.push(`[${others} more ${are} outside of the project, or have no place]`);
          }
          // The place where the name is made is one of them, so an empty list says only that the server does not know the name.
          const said = lines.length === 0 ? KNOWS_NOTHING : lines.join("\n");
          const value = found.map(({ path, span }) => ({
            path,
            line: span.start.line + 1,
            column: span.start.character + 1,
          }));
          return { ok: true, text: said, value: { found: value, others } };
        },
      };
    },
  };
}

const KNOWS_NOTHING =
  "The language server names no place, not even the place where the name is made. So it does not know this name, and somebody can use it all the same. Use code_impact, or search with bash.";

/** The lines with their words, as far as this run may read the file. The kernel judges that. */
async function shownLines(
  code: Pick<CodeAccess, "read">,
  path: string,
  numbers: readonly number[],
  signal: AbortSignal,
): Promise<string[]> {
  const first = numbers[0] ?? 1;
  const last = numbers.at(-1) ?? first;
  const words = new Map<number, string>();
  try {
    const { lines } = await code.read(path, first, last - first + 1, signal);
    for (const line of lines) words.set(line.line, line.text);
  } catch (error) {
    if (signal.aborted) throw error;
    // intentionally ignored: the place is still true without its words
  }
  return numbers.map((number) => {
    const line = words.get(number);
    return `${path}:${number}${line === undefined ? "" : ` ${oneLine(line, 200)}`}`;
  });
}

/** What a rename would change. It is worked out before the kernel is asked, because nobody knows the files earlier. */
interface Renaming {
  readonly asks: readonly ActionRequest[];
  readonly versions: readonly Version[];
  readonly count: number;
}

function renameTool(options: CodeToolsOptions): Tool {
  const planned = new WeakMap<object, Renaming>();
  return {
    name: "rename_symbol",
    source: CODE_SOURCE,
    toolClass: "edit",
    changes: true,
    description:
      "Gives a function, class, variable or other symbol a new name in every file that uses it, with the help of the language server of the project. path and line say where the old name stands; without line it is its first place in the file.",
    parameters: {
      type: "object",
      properties: { ...place, to: text },
      required: ["path", "name", "to"],
      additionalProperties: false,
    },
    async asks(values, context) {
      const renaming = await renamed(options, values, context);
      planned.set(values, renaming);
      return renaming.asks;
    },
    async prepare(values) {
      const { versions = [], count = 0 } = planned.get(values) ?? {};
      if (versions.length === 0) throw invalid("the new name was not planned.");
      const [from, to] = [String(values.name), String(values.to)];
      const files = versions.map(({ place }) => place.relative);
      const answer = `${from} is ${to} now: ${count} places in ${files.length} files.\n${files.join("\n")}`;
      return written(`rename ${from} to ${to} in`, versions, answer, options.watch);
    },
    probe: look,
  };
}

/** Each file is read only after the kernel has allowed it. The first one that it refuses is the answer. */
async function renamed(
  { kernel, servers }: CodeToolsOptions,
  values: Values,
  { contract, signal }: CallContext,
): Promise<Renaming> {
  const { root } = contract.project;
  const [name, to] = [String(values.name), String(values.to)];
  if (/\s/.test(to)) throw invalid("a new name has no spaces.");
  const asks: ActionRequest[] = [];
  const allowed = async (place: Place): Promise<boolean> => {
    const own = [request("fs_read", "edit", place), request("fs_write", "edit", place)];
    asks.push(...own);
    for (const one of own) {
      if ((await kernel.check(one, signal)).verdict === "deny") return false;
    }
    return true;
  };
  const refused = () => ({ asks: asks.slice(-2), versions: [], count: 0 });
  const at = await placeOf(root, String(values.path));
  if (!(await allowed(at))) return refused();
  const file = await fileAt(at);
  const position = positionOf(file, name, values.line);
  const edits = await withServer(servers, file, signal, (server) =>
    server.rename({ path: at.relative, position }, to, { ms: PATIENCE_MS, signal }),
  );
  if (edits === null || edits.size === 0) throw invalid(`${name} cannot get a new name here.`);
  if (edits.size > MOST_FILES) {
    throw invalid(`it stands in ${edits.size} files, more than ${MOST_FILES}.`);
  }
  const versions: Version[] = [];
  let count = 0;
  for (const [path, parts] of [...edits].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const place = await placeOf(root, path);
    const isFirst = place.relative === at.relative;
    if (!isFirst && !(await allowed(place))) return refused();
    const old = isFirst ? file : await fileAt(place);
    versions.push(versionOf(old, withEdits(old.text, parts, name, to)));
    count += parts.length;
  }
  return { asks, versions, count };
}

/** Asks the server about a file whose text it has just got, and lets go of the file again. */
async function withServer<T>(
  servers: LanguageServers,
  file: TextFile,
  signal: AbortSignal,
  ask: (server: LanguageServer) => Promise<T>,
): Promise<T> {
  const path = file.place.relative;
  const name = languageOf(path)?.server;
  for (let again = false; ; again = true) {
    const server = name === undefined ? null : await servers.get(name, signal);
    if (server === null) {
      const why = servers.missing().find(({ language }) => language === name)?.why;
      const reason = why === undefined ? "" : ` (${oneLine(why, 200)})`;
      const text = `there is no language server for ${path} here${reason}. Use code_impact, or search with bash.`;
      throw new ToolError("ERR_CODE_SERVER_NONE", text, "none");
    }
    try {
      server.know(path, file.text);
      return await ask(server);
    } catch (error) {
      const hasEnded = codeOf(error, "") === "ERR_CODE_SERVER_ENDED";
      if (again || !hasEnded)
        throw new ToolError(codeOf(error, "ERR_CODE_SERVER"), messageOf(error), "none");
    } finally {
      // Also after a refusal: a server that kept this text would answer about it when the file is another one.
      server.forget(path);
    }
  }
}

async function fileAt(place: Place): Promise<TextFile> {
  const file = await readTextFile(place);
  if (file !== null) return file;
  throw new ToolError("ERR_FILE_MISSING", `there is no file ${place.relative}`, "none");
}

/** Where a whole name stands in a line, or its first place in the file. */
function positionOf(file: TextFile, name: string, wanted: Values[string] | undefined): Position {
  const lines = linesOf(file.text);
  const letter = /[\p{L}\p{N}_$]/u;
  const columnIn = (line: string): number => {
    for (let at = line.indexOf(name); at !== -1; at = line.indexOf(name, at + 1)) {
      const [before, after] = [line.slice(0, at).at(-1) ?? "", line.charAt(at + name.length)];
      if (!letter.test(before) && !letter.test(after)) return at;
    }
    return -1;
  };
  const from = typeof wanted === "number" ? wanted - 1 : 0;
  const to = typeof wanted === "number" ? wanted : lines.length;
  for (let line = from; line < to; line += 1) {
    const character = columnIn(lines[line] ?? "");
    if (character !== -1) return { line, character };
  }
  const where =
    typeof wanted === "number" ? `line ${wanted} of ${file.place.relative}` : file.place.relative;
  throw new ToolError(
    "ERR_CODE_UNKNOWN",
    `the name ${oneLine(name, 80)} does not stand in ${where}`,
    "none",
  );
}

/**
 * The text with all changes. The places are those of the old text, so the last one is made first. Each of them has to be the
 * old name or a place beside it. A server that has not seen the last change of a file would hit something else. What it writes there has
 * to be the new name: the model and the owner were told of a new name, and not of any other words.
 */
export function withEdits(
  text: string,
  edits: readonly TextEdit[],
  name: string,
  to: string,
): string {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const offset = ({ line, character }: Position): number => {
    const start = starts[line];
    const end = (starts[line + 1] ?? text.length + 1) - 1;
    if (start === undefined || start + character > end) throw otherVersion();
    return start + character;
  };
  const parts = edits
    .map(({ span, text: words }) => ({ from: offset(span.start), until: offset(span.end), words }))
    .sort((a, b) => b.from - a.from || b.until - a.until);
  let result = text;
  let limit = text.length;
  for (const { from, until, words } of parts) {
    if (from > until || until > limit) {
      throw new ToolError("ERR_CODE_SERVER", "two of its changes touch the same place", "none");
    }
    const isAfter = from === until && text.endsWith(name, from);
    const isBefore = from === until && text.startsWith(name, from);
    if (text.slice(from, until) !== name && !isAfter && !isBefore) throw otherVersion();
    const isMeant =
      (isAfter && isPair(name + words, name, to)) ||
      (isBefore && isPair(words + name, name, to)) ||
      (from !== until && (words === to || isPair(words, name, to)));
    if (!isMeant) {
      const why =
        "the language server would write other words than the new name. Nothing was written.";
      throw new ToolError("ERR_CODE_SERVER", why, "none");
    }
    result = result.slice(0, from) + words + result.slice(until);
    limit = from;
  }
  return result;
}

/** Both names with what binds them where a short form stood: `{ old: new }` and `old as new`, in either order. */
function isPair(words: string, name: string, to: string): boolean {
  return [
    [name, to],
    [to, name],
  ].some(([first = "", second = ""]) => {
    if (!words.startsWith(first) || !words.endsWith(second)) return false;
    const between = words.slice(first.length, words.length - second.length);
    return first.length + second.length < words.length && /^(?: ?: ?| as )$/.test(between);
  });
}

const otherVersion = () =>
  new ToolError(
    "ERR_CODE_SERVER",
    "the language server means another version of a file. Nothing was written.",
    "none",
  );

const invalid = (why: string) =>
  new ToolError("ERR_EDIT_INVALID", `Nothing was written: ${why}`, "none");
