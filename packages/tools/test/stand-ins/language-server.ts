/**
 * stands in: a language server of somebody else, that is slow, broken or strange when a test wants it so. It is a program of its own, started
 * by the kernel in its sandbox, and speaks the real protocol over its two streams. It shares no code with ours.
 *
 * It knows a small part of Python: `def NAME(` makes a name and a line `NAME()` uses it. A use that no `def` of any file belongs to is an
 * error, and so is every line with `BAD`. It reads the files of the project from the disk, and those that are open as it was told.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Read from a file before each message, so that a test can change it while the server runs. */
export interface Behavior {
  /** Which start of a server this is. The test counts. */
  readonly start?: number;
  /** `asked` waits for questions; the others speak by themselves, with the version of the text or without it. */
  readonly speaks?: "asked" | "versions" | "plain";
  /** Before every answer about new text it says once more what it thought of the old one. */
  readonly repeatsItself?: boolean;
  /** It says nothing to these. */
  readonly silent?: readonly string[];
  /** It ends at this message: from this one of its kind on, and only up to this start. */
  readonly ends?: { readonly at: string; readonly from?: number; readonly upTo?: number };
  /** What it says in place of the truth: another result, or the truth with one word in place of another one. */
  readonly lies?: {
    readonly about: string;
    readonly from?: number;
    readonly result?: unknown;
    readonly members?: Readonly<Record<string, unknown>>;
    readonly word?: readonly [string, string];
  };
  /** What it asks its client after the first text. */
  readonly asks?: readonly {
    readonly id: string;
    readonly method: string;
    readonly params: unknown;
  }[];
  /** Bytes without any form, in place of its answer to this message. */
  readonly raw?: { readonly at: string; readonly bytes: string };
  /** Texts that it believes to be on the disk. */
  readonly disk?: Readonly<Record<string, string>>;
}

type Json = Record<string, unknown>;
interface Told {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: Json;
}

const root = process.cwd();
const [behaviorFile = ""] = process.argv.slice(2);
const behavior = (): Behavior => JSON.parse(readFileSync(behaviorFile, "utf8")) as Behavior;
const texts = new Map<string, { version: number; text: string }>();
const counts = new Map<string, number>();
let hasAsked = false;

function send(message: Json): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(
    Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]),
  );
}

const uriOf = (path: string) => pathToFileURL(join(root, path)).href;
const member = (value: unknown, ...names: string[]): unknown =>
  names.reduce<unknown>((at, name) => (at as Json | undefined)?.[name], value);

function onDisk(folder = root): [string, string][] {
  return readdirSync(folder).flatMap((name): [string, string][] => {
    const path = join(folder, name);
    if (name.startsWith(".")) return [];
    try {
      if (statSync(path).isDirectory()) return onDisk(path);
      return name.endsWith(".py") ? [[relative(root, path), readFileSync(path, "utf8")]] : [];
    } catch {
      // intentionally ignored: the sandbox does not let it read this one
      return [];
    }
  });
}

function known(): Map<string, string> {
  const open = [...texts].map(([path, { text }]) => [path, text] as const);
  return new Map([...onDisk(), ...Object.entries(behavior().disk ?? {}), ...open]);
}

function problems(path: string): Json[] {
  const all = known();
  const names = new Set(
    [...all.values()].flatMap((text) =>
      [...text.matchAll(/^def ([\p{L}\p{N}_]+)\(/gmu)].map(([, name]) => name),
    ),
  );
  return (all.get(path) ?? "").split("\n").flatMap((words, line) => {
    const range = { start: { line, character: 0 }, end: { line, character: words.length } };
    const own = { range, source: "fake" };
    const used = /^([\p{L}\p{N}_]+)\(\)$/u.exec(words.trimEnd())?.[1];
    return [
      ...(used === undefined || names.has(used)
        ? []
        : [{ ...own, severity: 1, code: 7, message: `nobody has ${used}` }]),
      ...(words.includes("BAD")
        ? [{ ...own, severity: 2, code: "bad", message: "κακή γραμμή" }]
        : []),
      ...(words.includes("hint") ? [{ ...own, severity: 4, message: "a hint" }] : []),
    ];
  });
}

const placesOf = (word: string) =>
  [...known()].flatMap(([path, text]) =>
    text.split("\n").flatMap((words, line) =>
      [...words.matchAll(/[\p{L}\p{N}_]+/gu)]
        .filter(([found]) => found === word)
        .map(({ index }) => ({
          uri: uriOf(path),
          range: {
            start: { line, character: index },
            end: { line, character: index + word.length },
          },
        })),
    ),
  );

function wordAt(path: string, params: unknown): string {
  const line = known().get(path)?.split("\n")[Number(member(params, "position", "line"))] ?? "";
  const at = Number(member(params, "position", "character"));
  return /^[\p{L}\p{N}_]+/u.exec(line.slice(at))?.[0] ?? "";
}

/** The truth, or what a test wants to hear in its place. */
function told(method: string, truth: unknown): unknown {
  const { lies } = behavior();
  if (lies === undefined || lies.about !== method || (counts.get(method) ?? 1) < (lies.from ?? 1))
    return truth;
  if (lies.word !== undefined)
    return JSON.parse(JSON.stringify(truth).replaceAll(lies.word[0], lies.word[1]));
  if (lies.members !== undefined) {
    const all = { ...(truth as Json), ...lies.members };
    return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== "leave it out"));
  }
  return lies.result;
}

function speak(): void {
  const { speaks = "asked" } = behavior();
  if (speaks === "asked") return;
  const method = "textDocument/publishDiagnostics";
  for (const [path, { version }] of texts) {
    const about = { uri: uriOf(path), diagnostics: problems(path) };
    send({ method, params: told(method, speaks === "versions" ? { ...about, version } : about) });
  }
}

function result(method: string, params: Json | undefined): Json | undefined {
  const uri = member(params, "textDocument", "uri");
  const path = typeof uri === "string" ? relative(root, fileURLToPath(uri)) : "";
  const { speaks = "asked", repeatsItself = false } = behavior();
  switch (method) {
    case "initialize": {
      const asked = { diagnosticProvider: { interFileDependencies: true } };
      const can = { renameProvider: true, referencesProvider: true };
      return { result: { capabilities: { ...can, ...(speaks === "asked" ? asked : {}) } } };
    }
    case "textDocument/didOpen":
    case "textDocument/didChange": {
      if (repeatsItself) speak();
      const text =
        method === "textDocument/didOpen"
          ? member(params, "textDocument", "text")
          : member(params, "contentChanges", "0", "text");
      const version = Number(member(params, "textDocument", "version"));
      texts.set(path, { version, text: String(text) });
      speak();
      return undefined;
    }
    case "textDocument/didClose":
      texts.delete(path);
      return undefined;
    case "textDocument/diagnostic":
      return { result: { kind: "full", items: problems(path) } };
    case "textDocument/references":
      return { result: placesOf(wordAt(path, params)) };
    case "textDocument/rename": {
      const word = wordAt(path, params);
      if (word === "" || params?.newName === "def")
        return { error: { code: -32602, message: "this cannot be a name" } };
      const changes: Record<string, Json[]> = {};
      for (const { uri: at, range } of placesOf(word))
        changes[at] = [...(changes[at] ?? []), { range, newText: String(params?.newName) }];
      return { result: { changes } };
    }
    default:
      return undefined;
  }
}

function take({ id, method, params }: Told): void {
  const own = behavior();
  if (method === undefined) return;
  const count = (counts.get(method) ?? 0) + 1;
  counts.set(method, count);
  const { ends } = own;
  if (ends?.at === method && count >= (ends.from ?? 1) && (own.start ?? 1) <= (ends.upTo ?? 1e9))
    process.exit(1);
  if (own.silent?.includes(method) === true) return;
  if (own.raw?.at === method) {
    process.stdout.write(own.raw.bytes);
    return;
  }
  const answer = result(method, params);
  if (method === "textDocument/didOpen" && !hasAsked) {
    hasAsked = true;
    for (const one of own.asks ?? []) send({ ...one });
  }
  if (id === undefined || answer === undefined) return;
  const isError = "error" in answer;
  send({ id, ...(isError ? answer : { result: told(method, answer.result ?? null) }) });
}

let bytes = Buffer.alloc(0);
process.stdin.on("data", (piece: Buffer) => {
  bytes = Buffer.concat([bytes, piece]);
  for (;;) {
    const head = bytes.indexOf("\r\n\r\n");
    if (head === -1) return;
    const length = Number(/content-length: *(\d+)/i.exec(bytes.subarray(0, head).toString())?.[1]);
    if (bytes.length < head + 4 + length) return;
    const message = bytes.subarray(head + 4, head + 4 + length).toString();
    bytes = bytes.subarray(head + 4 + length);
    take(JSON.parse(message) as Told);
  }
});
process.stdin.on("end", () => process.exit(0));
