/**
 * A language server for tests, in this program. Its language has two words: `def NAME` and `use NAME`. A `use` that no `def` of any
 * file belongs to is an error, and so is every line with `BAD`. It reads the "disk" for files that are not open.
 */
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JsonValue } from "@harness/protocol";
import type { Line } from "../../src/code-intel/access.ts";
import { Frames, framed, member } from "../../src/code-intel/rpc.ts";

export interface FakeOptions {
  readonly root: string;
  /** What lies on the disk, by path. */
  readonly disk: Map<string, string>;
  /** `asked` waits for questions; the others speak by themselves, with the version of the text or without it. */
  readonly speaks?: "asked" | "versions" | "plain";
  /** Called for each message. `silent` swallows it, and `dead` ends the server. */
  readonly on?: (method: string, count: number) => "silent" | "dead" | undefined;
  /** What it says in place of the true answer to a method, or in place of what it would say by itself. */
  readonly lies?: (method: string, truth: JsonValue) => JsonValue;
  /** Before every answer about new text it says once more what it thought of the old one. */
  readonly repeatsItself?: boolean;
}

export class FakeServer implements Line {
  readonly heard: { readonly method: string; readonly params: JsonValue | undefined }[] = [];
  readonly answers: JsonValue[] = [];
  readonly #options: FakeOptions;
  readonly #frames = new Frames();
  readonly #open = new Map<string, { version: number; text: string }>();
  #waiting: Buffer[] = [];
  #why: string | null = null;
  #ready = Promise.withResolvers<void>();

  constructor(options: FakeOptions) {
    this.#options = options;
  }

  /** Whose text it holds. For every other file it believes the disk. */
  get open(): string[] {
    return [...this.#open.keys()];
  }

  get isEnded(): boolean {
    return this.#why !== null;
  }

  end(why: string): void {
    this.#why ??= why;
    this.#ready.resolve();
  }

  async send(bytes: Buffer): Promise<void> {
    if (this.#why !== null) return;
    for (const message of this.#frames.add(bytes)) this.#take(message);
  }

  async receive(): Promise<{ bytes: Buffer; why: string | null }> {
    while (this.#waiting.length === 0 && this.#why === null) await this.#ready.promise;
    this.#ready = Promise.withResolvers<void>();
    // In pieces that end anywhere, also in the middle of a letter.
    const next = this.#waiting.shift() ?? Buffer.alloc(0);
    if (next.length > 7) this.#waiting.unshift(next.subarray(7));
    return { bytes: next.subarray(0, 7), why: this.#waiting.length === 0 ? this.#why : null };
  }

  async close(): Promise<void> {
    this.end("closed");
  }

  /** A question of the server to its client. */
  ask(id: string, method: string, params: JsonValue): void {
    this.#say({ jsonrpc: "2.0", id, method, params });
  }

  raw(bytes: Buffer): void {
    this.#waiting.push(bytes);
    this.#ready.resolve();
  }

  #say(message: JsonValue): void {
    this.raw(framed(message));
  }

  #take(message: JsonValue): void {
    const method = member(message, "method");
    const [id, params] = [member(message, "id"), member(message, "params")];
    if (typeof method !== "string") {
      this.answers.push(message);
      return;
    }
    this.heard.push({ method, params });
    const count = this.heard.filter((one) => one.method === method).length;
    const fate = this.#options.on?.(method, count);
    if (fate === "dead") this.end("it broke");
    if (fate !== undefined) return;
    const result = this.#result(method, params);
    if (id === undefined || result === undefined) return;
    const { lies } = this.#options;
    const told = lies === undefined ? result : { result: lies(method, result.result ?? null) };
    this.#say({ jsonrpc: "2.0", id, ...told });
  }

  #result(method: string, params: JsonValue | undefined): Record<string, JsonValue> | undefined {
    const path = this.#path(member(params, "textDocument", "uri"));
    const { speaks = "asked" } = this.#options;
    switch (method) {
      case "initialize": {
        const asked = { diagnosticProvider: { interFileDependencies: true } };
        const can = { renameProvider: true, referencesProvider: true };
        return { result: { capabilities: { ...can, ...(speaks === "asked" ? asked : {}) } } };
      }
      case "textDocument/didOpen":
      case "textDocument/didChange": {
        if (this.#options.repeatsItself === true) this.#speak();
        const isOpen = method === "textDocument/didOpen";
        const text = isOpen
          ? member(params, "textDocument", "text")
          : member((member(params, "contentChanges") as JsonValue[])[0], "text");
        const version = Number(member(params, "textDocument", "version"));
        this.#open.set(path, { version, text: String(text) });
        this.#speak();
        return undefined;
      }
      case "textDocument/didClose":
        this.#open.delete(path);
        return undefined;
      case "textDocument/diagnostic":
        return { result: { kind: "full", items: this.#problems(path) } };
      case "textDocument/references":
        return { result: this.#places(this.#wordAt(path, params)) };
      case "textDocument/rename": {
        const word = this.#wordAt(path, params);
        if (word === "" || member(params, "newName") === "def") {
          return { error: { code: -32602, message: "this cannot be a name" } };
        }
        const changes: Record<string, JsonValue[]> = {};
        for (const { uri, range } of this.#places(word)) {
          const newText = String(member(params, "newName"));
          changes[uri] = [...(changes[uri] ?? []), { range, newText }];
        }
        return { result: { changes } };
      }
      default:
        return undefined;
    }
  }

  #speak(): void {
    const { speaks = "asked" } = this.#options;
    if (speaks === "asked") return;
    for (const [path, { version }] of this.#open) {
      const about = { uri: this.#uri(path), diagnostics: this.#problems(path) };
      const truth = speaks === "versions" ? { ...about, version } : about;
      const method = "textDocument/publishDiagnostics";
      this.#say({ jsonrpc: "2.0", method, params: this.#options.lies?.(method, truth) ?? truth });
    }
  }

  #texts(): Map<string, string> {
    const open = [...this.#open].map(([path, { text }]) => [path, text] as const);
    return new Map([...this.#options.disk, ...open]);
  }

  #problems(path: string): JsonValue[] {
    const texts = this.#texts();
    const known = new Set([...texts.values()].flatMap((text) => wordsAfter("def", text)));
    const lines = (texts.get(path) ?? "").split("\n");
    return lines.flatMap((words, line) => {
      const range = { start: { line, character: 0 }, end: { line, character: words.length } };
      const own = { range, source: "fake" };
      const missing = wordsAfter("use", words).filter((name) => !known.has(name));
      return [
        ...missing.map((name) => ({ ...own, severity: 1, code: 7, message: `nobody has ${name}` })),
        ...(words.includes("BAD")
          ? [{ ...own, severity: 2, code: "bad", message: "κακή γραμμή" }]
          : []),
        ...(words.includes("hint") ? [{ ...own, severity: 4, message: "a hint" }] : []),
      ];
    });
  }

  #wordAt(path: string, params: JsonValue | undefined): string {
    const line = this.#texts().get(path)?.split("\n")[Number(member(params, "position", "line"))];
    const at = Number(member(params, "position", "character"));
    return /^[\p{L}\p{N}_]+/u.exec(line?.slice(at) ?? "")?.[0] ?? "";
  }

  #places(word: string): { uri: string; range: JsonValue }[] {
    return [...this.#texts()].flatMap(([path, text]) =>
      text.split("\n").flatMap((words, line) =>
        [...words.matchAll(/[\p{L}\p{N}_]+/gu)]
          .filter(([found]) => found === word)
          .map(({ index }) => ({
            uri: this.#uri(path),
            range: {
              start: { line, character: index },
              end: { line, character: index + word.length },
            },
          })),
      ),
    );
  }

  #uri(path: string): string {
    return pathToFileURL(join(this.#options.root, path)).href;
  }

  #path(uri: JsonValue | undefined): string {
    return typeof uri === "string" ? relative(this.#options.root, fileURLToPath(uri)) : "";
  }
}

function wordsAfter(word: string, text: string): string[] {
  return [...text.matchAll(new RegExp(`\\b${word} ([\\p{L}\\p{N}_]+)`, "gu"))].map(
    ([, name]) => name ?? "",
  );
}
