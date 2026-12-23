/**
 * One language server of the owner (plan §7.5), from its first word to its end. It learns the texts of the files that an edit
 * touches, and says what is wrong in them, who uses a name, and what a new name would change. It changes no file itself.
 */
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { JsonValue } from "@harness/protocol";
import { type Clock, systemClock } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import type { Line } from "./access.ts";
import { languageOf } from "./languages.ts";
import type { Problem } from "./problems.ts";
import { type Members, member, Rpc, ServerRefusal } from "./rpc.ts";

/** A place in a file, counted from 0, in units of UTF-16, as the protocol does it and as JavaScript does it. */
export interface Position {
  readonly line: number;
  readonly character: number;
}

export interface Span {
  readonly start: Position;
  readonly end: Position;
}

export interface Place {
  /** In the project, with `/`. */
  readonly path: string;
  readonly span: Span;
}

export interface Uses {
  readonly places: readonly Place[];
  /** Places outside of the project, or without a place. */
  readonly others: number;
}

export interface TextEdit {
  readonly span: Span;
  readonly text: string;
}

export interface Limits {
  readonly ms: number;
  readonly signal: AbortSignal;
}

const START_MS = 60_000;
/** After its last word about a version, a server that speaks by itself has said everything. */
const QUIET_MS = 500;
const MOST_OPEN = 60;
/** "Ask again", in two forms. */
const AGAIN: readonly number[] = [-32801, -32802];

interface Document {
  readonly version: number;
  readonly text: string;
  /** Its place in the order of everything that was said. */
  readonly order: number;
}

interface Published {
  readonly version: number | null;
  readonly items: JsonValue;
  readonly at: number;
  readonly order: number;
}

export class LanguageServer {
  readonly #root: string;
  readonly #clock: Clock;
  readonly #rpc: Rpc;
  #can: JsonValue = null;
  #version = 0;
  #order = 0;
  readonly #documents = new Map<string, Document>();
  readonly #published = new Map<string, Published>();
  /** Whoever waits for the next word of the server. */
  #heard = Promise.withResolvers<void>();

  private constructor(line: Line, root: string, clock: Clock) {
    this.#root = root;
    this.#clock = clock;
    this.#rpc = new Rpc({
      line,
      clock,
      onNotice: (method, params) => this.#notice(method, params),
      answer: (method, params) => this.#answer(method, params),
    });
    void this.#rpc.end.then(() => this.#heard.resolve());
  }

  /** `root` is the real folder of the project. A server whose start is stopped is ended. */
  static async start(
    line: Line,
    root: string,
    clock: Clock = systemClock,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<LanguageServer> {
    const server = new LanguageServer(line, root, clock);
    const folder = server.#uri(".");
    const about = {
      processId: null,
      rootUri: folder,
      workspaceFolders: [{ uri: folder, name: "project" }],
      capabilities: CLIENT,
    };
    try {
      const hello = await server.#rpc.request("initialize", about, { ms: START_MS, signal });
      server.#can = member(hello, "capabilities") ?? null;
      const encoding = member(server.#can, "positionEncoding") ?? "utf-16";
      if (encoding !== "utf-16") {
        throw new ToolError("ERR_CODE_SERVER", `it counts letters as ${String(encoding)}`, "none");
      }
      server.#rpc.notify("initialized", {});
      return server;
    } catch (error) {
      await server.close();
      throw error;
    }
  }

  get ended(): string | null {
    return this.#rpc.ended;
  }

  async close(): Promise<void> {
    await this.#rpc.close().catch(() => undefined); // intentionally ignored: the kernel ends it when it is idle
  }

  /** Tells the server which text a file has now. It believes this and not the disk. */
  know(path: string, text: string): void {
    const old = this.#documents.get(path);
    if (old?.text === text) return;
    const language = languageOf(path);
    if (language === null) return;
    this.#version += 1;
    const [uri, version] = [this.#uri(path), this.#version];
    if (old === undefined) {
      const textDocument = { uri, languageId: language.id, version, text };
      this.#rpc.notify("textDocument/didOpen", { textDocument });
    } else {
      const change = { textDocument: { uri, version }, contentChanges: [{ text }] };
      this.#rpc.notify("textDocument/didChange", change);
    }
    this.#documents.delete(path);
    this.#order += 1;
    this.#documents.set(path, { version, text, order: this.#order });
    const [oldest] = this.#documents.keys();
    if (this.#documents.size > MOST_OPEN && oldest !== undefined) this.forget(oldest);
  }

  /** From now on the server believes the disk again. */
  forget(path: string): void {
    if (!this.#documents.delete(path)) return;
    this.#published.delete(path);
    // One that has ended knows nothing any more.
    if (this.ended !== null) return;
    this.#rpc.notify("textDocument/didClose", { textDocument: { uri: this.#uri(path) } });
  }

  /** What has happened to files on the disk. */
  moved(files: readonly { readonly path: string; readonly fate: string }[]): void {
    if (files.length === 0) return;
    const changes = files.map(({ path, fate }) => ({
      uri: this.#uri(path),
      type: FATES[fate] ?? 2,
    }));
    this.#rpc.notify("workspace/didChangeWatchedFiles", { changes });
    for (const { path } of files) {
      const text = this.#documents.get(path)?.text;
      const textDocument = { uri: this.#uri(path) };
      if (text !== undefined) this.#rpc.notify("textDocument/didSave", { textDocument, text });
    }
  }

  /** What is wrong in files that it knows. Throws when the server does not say it in time. */
  async problems(paths: readonly string[], limits: Limits): Promise<Problem[]> {
    const asks = member(this.#can, "diagnosticProvider");
    const isAsked = typeof asks === "object" && asks !== null;
    const lists = isAsked
      ? await Promise.all(paths.map((path) => this.#pull(path, limits)))
      : await this.#wait(paths, limits);
    return lists.flat();
  }

  /** Every use in the project, and how many places the server named that are not in it. */
  async references(at: { path: string; position: Position }, limits: Limits): Promise<Uses> {
    this.#mustDo("referencesProvider", "find references");
    const params = { ...this.#at(at), context: { includeDeclaration: true } };
    const found = await this.#rpc.request("textDocument/references", params, limits);
    const all = Array.isArray(found) ? found : [];
    const places = all.flatMap((item) => {
      const path = this.#path(member(item, "uri"));
      const span = spanOf(member(item, "range"));
      return path === null || span === null ? [] : [{ path, span }];
    });
    return { places, others: all.length - places.length };
  }

  /** What a new name changes, by file. Null when there is nothing with a name at this place. */
  async rename(
    at: { path: string; position: Position },
    newName: string,
    limits: Limits,
  ): Promise<Map<string, TextEdit[]> | null> {
    this.#mustDo("renameProvider", "rename");
    const params = { ...this.#at(at), newName };
    const edit = await this.#rpc.request("textDocument/rename", params, limits);
    if (edit === null) return null;
    return this.#edits(edit);
  }

  #at({ path, position }: { path: string; position: Position }): Members {
    const { line, character } = position;
    return { textDocument: { uri: this.#uri(path) }, position: { line, character } };
  }

  #mustDo(ability: string, what: string): void {
    const can = member(this.#can, ability);
    if (can !== undefined && can !== null && can !== false) return;
    throw new ToolError("ERR_CODE_SERVER", `this language server cannot ${what}`, "none");
  }

  #edits(edit: JsonValue): Map<string, TextEdit[]> {
    const all = new Map<string, TextEdit[]>();
    const add = (uri: JsonValue | undefined, edits: JsonValue | undefined) => {
      const path = this.#path(uri);
      if (path === null || !Array.isArray(edits)) {
        const text = "the new name would change something outside the project";
        throw new ToolError("ERR_PATH_OUTSIDE", text, "none");
      }
      const parts = edits.map((item) => {
        const [span, text] = [spanOf(member(item, "range")), member(item, "newText")];
        if (span !== null && typeof text === "string") return { span, text };
        throw new ToolError("ERR_CODE_SERVER", "its answer has a change without a place", "none");
      });
      all.set(path, [...(all.get(path) ?? []), ...parts]);
    };
    const steps = member(edit, "documentChanges");
    if (Array.isArray(steps)) {
      for (const step of steps) {
        if (member(step, "kind") !== undefined) {
          const text = "the new name needs another name for a file too. That cannot be done here.";
          throw new ToolError("ERR_CODE_SERVER", text, "none");
        }
        add(member(step, "textDocument", "uri"), member(step, "edits"));
      }
      return all;
    }
    const changes = member(edit, "changes");
    if (typeof changes === "object" && changes !== null && !Array.isArray(changes)) {
      for (const [uri, edits] of Object.entries(changes)) add(uri, edits);
    }
    return all;
  }

  async #pull(path: string, limits: Limits): Promise<Problem[]> {
    const until = this.#clock.now() + limits.ms;
    const params = { textDocument: { uri: this.#uri(path) } };
    for (;;) {
      const ms = Math.max(1, until - this.#clock.now());
      try {
        const answer = await this.#rpc.request("textDocument/diagnostic", params, {
          ...limits,
          ms,
        });
        return problemsIn(path, member(answer, "items"));
      } catch (error) {
        const isAgain = error instanceof ServerRefusal && AGAIN.includes(error.number);
        if (!isAgain || this.#clock.now() >= until) throw error;
        await this.#clock.sleep(QUIET_MS / 5, limits.signal);
      }
    }
  }

  /** For a server that speaks by itself: its word about the versions of now, and then a while of silence. */
  async #wait(paths: readonly string[], limits: Limits): Promise<Problem[][]> {
    const until = this.#clock.now() + limits.ms;
    const stop = new AbortController();
    const signal = AbortSignal.any([limits.signal, stop.signal]);
    try {
      for (;;) {
        if (this.ended !== null) throw new ToolError("ERR_CODE_SERVER_ENDED", this.ended, "none");
        const now = this.#clock.now();
        const last = Math.max(0, ...[...this.#published.values()].map(({ at }) => at));
        const isKnown = paths.every((path) => this.#isCurrent(path));
        if (isKnown && now - last >= QUIET_MS) break;
        if (now >= until) {
          const text = `it has not looked at the files in ${limits.ms / 1_000} seconds`;
          throw new ToolError("ERR_CODE_SERVER_SLOW", text, "none");
        }
        const next = isKnown ? Math.min(until, last + QUIET_MS) : until;
        await Promise.race([this.#heard.promise, this.#clock.sleep(next - now, signal)]);
      }
    } finally {
      stop.abort();
    }
    // It has nothing to say about a file that it was never shown.
    return paths.map((path) => {
      const said = this.#published.get(path);
      return said === undefined ? [] : problemsIn(path, said.items);
    });
  }

  #isCurrent(path: string): boolean {
    const [document, published] = [this.#documents.get(path), this.#published.get(path)];
    if (document === undefined || published === undefined) return document === published;
    // A server that names no version may still speak about the text of before.
    return published.version === null
      ? published.order > document.order
      : published.version === document.version;
  }

  #notice(method: string, params: JsonValue | undefined): void {
    if (method !== "textDocument/publishDiagnostics") return;
    const path = this.#path(member(params, "uri"));
    const items = member(params, "diagnostics");
    if (path === null) return;
    const version = member(params, "version");
    this.#order += 1;
    this.#published.set(path, {
      version: typeof version === "number" ? version : null,
      items: items ?? null,
      at: this.#clock.now(),
      order: this.#order,
    });
    this.#heard.resolve();
    this.#heard = Promise.withResolvers<void>();
  }

  /** The questions that servers ask at their start. None of them gets anything but "no wish". */
  #answer(method: string, params: JsonValue | undefined): JsonValue | undefined {
    if (method === "workspace/configuration") {
      const items = member(params, "items");
      return Array.isArray(items) ? items.map(() => null) : [];
    }
    if (method === "workspace/applyEdit") return { applied: false };
    if (method === "workspace/workspaceFolders") return [{ uri: this.#uri("."), name: "project" }];
    return ACCEPTED.includes(method) ? null : undefined;
  }

  #uri(path: string): string {
    return pathToFileURL(join(this.#root, path)).href;
  }

  /** The path in the project, or null for everything else. */
  #path(uri: JsonValue | undefined): string | null {
    if (typeof uri !== "string") return null;
    let absolute: string;
    try {
      absolute = fileURLToPath(uri);
    } catch {
      // intentionally ignored: a place that is no file is none in this project
      return null;
    }
    const inside = relative(this.#root, absolute).split(sep).join("/");
    if (inside === "" || inside === ".." || inside.startsWith("../") || inside.startsWith("/"))
      return null;
    // Some servers write an accent as a sign of its own.
    const known = [...this.#documents.keys()].find((path) => same(path, inside));
    return known ?? inside;
  }
}

const FATES: { readonly [fate: string]: number } = { new: 1, changed: 2, gone: 3 };

const same = (one: string, other: string): boolean => one.normalize() === other.normalize();

const ACCEPTED: readonly string[] = [
  "client/registerCapability",
  "client/unregisterCapability",
  "window/showMessageRequest",
  "window/workDoneProgress/create",
  "workspace/codeLens/refresh",
  "workspace/diagnostic/refresh",
  "workspace/inlayHint/refresh",
  "workspace/semanticTokens/refresh",
];

const CLIENT = {
  general: { positionEncodings: ["utf-16"] },
  textDocument: {
    synchronization: { didSave: true },
    publishDiagnostics: { versionSupport: true },
    diagnostic: { relatedDocumentSupport: false },
    references: {},
    rename: { prepareSupport: false },
  },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    didChangeWatchedFiles: { dynamicRegistration: false },
    workspaceEdit: { documentChanges: true, resourceOperations: [] },
  },
};

function positionOf(value: JsonValue | undefined): Position | null {
  const [line, character] = [member(value, "line"), member(value, "character")];
  const isPlace = (number: JsonValue | undefined): number is number =>
    Number.isSafeInteger(number) && Number(number) >= 0;
  return isPlace(line) && isPlace(character) ? { line, character } : null;
}

function spanOf(value: JsonValue | undefined): Span | null {
  const [start, end] = [positionOf(member(value, "start")), positionOf(member(value, "end"))];
  return start === null || end === null ? null : { start, end };
}

/**
 * Errors and warnings. Hints and notes would only cost the model its attention. A server that gives no list has not said that there is
 * nothing, and a problem in a strange form is still a problem.
 */
function problemsIn(path: string, items: JsonValue | undefined): Problem[] {
  if (!Array.isArray(items)) {
    throw new ToolError("ERR_CODE_SERVER", `it gave no list of problems for ${path}`, "none");
  }
  return items.flatMap((item) => {
    const start = positionOf(member(item, "range", "start")) ?? { line: 0, character: 0 };
    const severity = member(item, "severity") ?? 1;
    if (severity === 3 || severity === 4) return [];
    const words = member(item, "message", "value") ?? member(item, "message");
    const message = typeof words === "string" ? words : "a problem without words";
    const [source, code] = [member(item, "source"), member(item, "code")];
    return {
      path,
      line: start.line + 1,
      column: start.character + 1,
      severity: severity === 2 ? ("warning" as const) : ("error" as const),
      source: typeof source === "string" ? source : "",
      code: typeof code === "string" || typeof code === "number" ? String(code) : "",
      message,
    };
  });
}
