/**
 * The files of a project before and after each change of the harness (plan §7.6 "Snapshots"). Each change that a tool may make is
 * bracketed by two manifests of the project: what the files were, and what they are. The content goes into a store next to the
 * kernel (outside the project), once per content, so that a rewind can bring any of it back.
 *
 * Nothing here follows a link, writes into `.git`, or reads a file that is too long to keep. A project with more files than
 * `MOST_FILES` gets a manifest that says it is partial: what is not in it is not known, and a rewind leaves it alone.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { RuntimeError } from "../errors.ts";
import type { PlannedCall, ToolHost, ToolOutcome } from "../loop/ports.ts";

/** More files than this in a project: the manifest says that the rest is not known. */
export const MOST_FILES = 20_000;
/** A file longer than this is not kept: its content cannot be brought back, so nothing is written over it. */
export const MOST_KEPT_BYTES = 16 * 1024 * 1024;
const GIT = ".git";

export type Kind = "file" | "dir" | "link" | "other";

export interface Entry {
  /** The name as the disk has it, with "/" between the folders. */
  readonly path: string;
  readonly kind: Kind;
  readonly mode: number;
  /** The digest of a kept file. Null for a file that is not kept, a folder, a link, or a thing of another kind. */
  readonly sha256: string | null;
  readonly bytes: number;
  /** A link is written down as it is, and never followed. */
  readonly target?: string;
}

export interface Manifest {
  readonly id: string;
  /** More files than `MOST_FILES`: the entries stop there. */
  readonly partial: boolean;
  /** By the name in Unicode NFC, so that the same name is the same key on every disk. */
  readonly entries: Readonly<Record<string, Entry>>;
}

export interface LogRecord {
  readonly at: string;
  readonly session: string;
  readonly run: string;
  readonly turn: number;
  readonly call: string;
  readonly phase: "begin" | "end";
  readonly manifest: string;
}

/** The store of one project, next to the kernel: its content, its manifests, and the log of its changes. */
export class Store {
  readonly #dir: string;
  /** More files than this in the project: the manifests say that the rest is not known. */
  readonly most: number;

  constructor(dir: string, most = MOST_FILES) {
    this.#dir = dir;
    this.most = most;
  }

  get dir(): string {
    return this.#dir;
  }

  async putBlob(sha256: string, bytes: Buffer): Promise<void> {
    const file = join(this.#dir, "blobs", sha256);
    if (await exists(file)) return;
    await mkdir(join(this.#dir, "blobs"), { recursive: true });
    const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  }

  async blob(sha256: string): Promise<Buffer> {
    try {
      return await readFile(join(this.#dir, "blobs", sha256));
    } catch {
      throw new RuntimeError("ERR_SNAPSHOT_LOST", "the content of a file of a snapshot is gone");
    }
  }

  async putManifest(manifest: Manifest): Promise<void> {
    await mkdir(join(this.#dir, "manifests"), { recursive: true });
    const file = join(this.#dir, "manifests", `${manifest.id}.json`);
    await writeFile(file, JSON.stringify(manifest), { flag: "w", mode: 0o600 });
  }

  async manifest(id: string): Promise<Manifest> {
    try {
      return JSON.parse(await readFile(join(this.#dir, "manifests", `${id}.json`), "utf8"));
    } catch {
      throw new RuntimeError("ERR_SNAPSHOT_LOST", "a manifest of the snapshots is gone");
    }
  }

  async append(record: LogRecord): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    await appendFile(join(this.#dir, "log.jsonl"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  /** Every record, in the order in which they were written. A line that does not read is left out. */
  async log(): Promise<LogRecord[]> {
    let text: string;
    try {
      text = await readFile(join(this.#dir, "log.jsonl"), "utf8");
    } catch {
      return [];
    }
    const records: LogRecord[] = [];
    for (const line of text.split("\n")) {
      if (line === "") continue;
      try {
        records.push(JSON.parse(line) as LogRecord);
      } catch {
        // intentionally ignored: a line that was cut off when the program stopped
      }
    }
    return records;
  }

  /**
   * Holds the store for one program at a time. A lock whose program has gone is taken over; another live one is a refusal.
   */
  async locked<T>(work: () => Promise<T>): Promise<T> {
    const file = join(this.#dir, "lock");
    await mkdir(this.#dir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await writeFile(file, `${process.pid}\n`, { flag: "wx" });
        break;
      } catch (error) {
        if (errnoOf(error) !== "EEXIST" || attempt === 1) {
          throw new RuntimeError(
            "ERR_SNAPSHOT_BUSY",
            "another change of this project is under way",
          );
        }
        const holder = Number.parseInt(await readFile(file, "utf8").catch(() => ""), 10);
        if (alive(holder)) {
          throw new RuntimeError(
            "ERR_SNAPSHOT_BUSY",
            "another change of this project is under way",
          );
        }
        await rm(file, { force: true });
      }
    }
    try {
      return await work();
    } finally {
      await rm(file, { force: true });
    }
  }
}

/** The store of a project under the app home: its name is the digest of the root, so two projects never share it. */
export function storeFor(appHome: string, root: string, most?: number): Store {
  const digest = createHash("sha256").update(root).digest("hex").slice(0, 32);
  return new Store(join(appHome, "snapshots", digest), most);
}

/** Every file, folder and link of the project as it is now. Nothing is changed. */
export async function capture(root: string, store: Store): Promise<Manifest> {
  const entries: Record<string, Entry> = {};
  let files = 0;
  let partial = false;

  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const child of await readdir(folder)) {
      if (partial) return;
      if (child === GIT) continue;
      const abs = join(folder, child);
      const path = prefix === "" ? child : `${prefix}/${child}`;
      const st = await lstat(abs);
      const mode = st.mode & 0o7777;
      if (st.isSymbolicLink()) {
        const target = await readlink(abs);
        entries[key(path)] = { path, kind: "link", mode, sha256: null, bytes: 0, target };
      } else if (st.isDirectory()) {
        entries[key(path)] = { path, kind: "dir", mode, sha256: null, bytes: 0 };
        await walk(abs, path);
      } else if (st.isFile()) {
        files += 1;
        if (files > store.most) {
          partial = true;
          return;
        }
        if (st.size > MOST_KEPT_BYTES) {
          entries[key(path)] = { path, kind: "file", mode, sha256: null, bytes: st.size };
        } else {
          const bytes = await readFile(abs);
          const sha256 = createHash("sha256").update(bytes).digest("hex");
          await store.putBlob(sha256, bytes);
          entries[key(path)] = { path, kind: "file", mode, sha256, bytes: bytes.length };
        }
      } else {
        entries[key(path)] = { path, kind: "other", mode, sha256: null, bytes: 0 };
      }
    }
  };
  await walk(root, "");
  const manifest = { id: randomBytes(12).toString("hex"), partial, entries };
  await store.putManifest(manifest);
  return manifest;
}

/** The key of a path: NFC, so that a name written in another Unicode form is the same name. */
export function key(path: string): string {
  return path.normalize("NFC");
}

/** Two entries say the same about a file: what it is, its mode, and its content or its link. */
export function sameEntry(a: Entry | undefined, b: Entry | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.kind === b.kind && a.mode === b.mode && a.sha256 === b.sha256 && a.target === b.target;
}

/**
 * The absolute place of a path of a manifest, if it is inside the project and nothing on the way is a link or a file. With `create`,
 * missing folders are made. Anything else is refused.
 */
export async function placeOf(root: string, path: string, create: boolean): Promise<string> {
  const parts = path.split("/");
  if (
    parts.some(
      (part) => part === "" || part === "." || part === ".." || part === GIT || part.includes("\0"),
    )
  ) {
    throw new RuntimeError(
      "ERR_SNAPSHOT_PATH",
      "a path of the snapshot is not one inside the project",
    );
  }
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const st = await lstatOrNull(current);
    if (st === null) {
      if (!create) return join(root, path);
      await mkdir(current);
    } else if (!st.isDirectory()) {
      throw new RuntimeError(
        "ERR_SNAPSHOT_PATH",
        "a folder of the snapshot is a link or a file now",
      );
    }
  }
  return join(root, path);
}

/** Brings one entry back as it was: content and mode of a file, a link as the link it was, or a folder. */
export async function putEntry(root: string, entry: Entry, store: Store): Promise<void> {
  const abs = await placeOf(root, entry.path, true);
  if (entry.kind === "dir") {
    if ((await lstatOrNull(abs)) === null) await mkdir(abs);
    return;
  }
  if (entry.kind === "file") {
    if (entry.sha256 === null) {
      throw new RuntimeError("ERR_SNAPSHOT_LOST", "the content of this file was not kept");
    }
    const bytes = await store.blob(entry.sha256);
    const temp = join(dirname(abs), `.${basename(abs)}.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temp, bytes, { flag: "wx", mode: entry.mode });
    await chmod(temp, entry.mode);
    await rename(temp, abs);
    return;
  }
  if (entry.kind === "link" && entry.target !== undefined) {
    await rm(abs, { force: true });
    await symlink(entry.target, abs);
    return;
  }
  throw new RuntimeError("ERR_SNAPSHOT_KIND", "this kind of thing is not brought back");
}

/** Takes a file away. A folder is never taken away here. */
export async function removeEntry(root: string, path: string): Promise<void> {
  const abs = await placeOf(root, path, false);
  const st = await lstatOrNull(abs);
  if (st === null) return;
  if (st.isDirectory()) throw new RuntimeError("ERR_SNAPSHOT_KIND", "a folder is not taken away");
  await rm(abs);
}

/** The file or link of a path now, read the same way as a manifest reads it. Null: nothing there. */
export async function entryNow(root: string, path: string, store: Store): Promise<Entry | null> {
  const abs = await placeOf(root, path, false);
  const st = await lstatOrNull(abs);
  if (st === null) return null;
  const mode = st.mode & 0o7777;
  if (st.isSymbolicLink())
    return { path, kind: "link", mode, sha256: null, bytes: 0, target: await readlink(abs) };
  if (st.isDirectory()) return { path, kind: "dir", mode, sha256: null, bytes: 0 };
  if (!st.isFile()) return { path, kind: "other", mode, sha256: null, bytes: 0 };
  if (st.size > MOST_KEPT_BYTES) return { path, kind: "file", mode, sha256: null, bytes: st.size };
  const bytes = await readFile(abs);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await store.putBlob(sha256, bytes);
  return { path, kind: "file", mode, sha256, bytes: bytes.length };
}

/** The place of one call in the log: its session, its run, its turn and its ID. */
export interface CallPlace {
  readonly session: string;
  readonly run: string;
  readonly turn: number;
  readonly callId: string;
}

/**
 * Brackets one call that may change files: a manifest before it and one after it, both in the log. The end is written also when the
 * call fails, because the files may have changed before it failed. A program that stops in between leaves a begin without an end,
 * which a rewind takes as not known.
 */
export async function bracketed<T>(
  root: string,
  store: Store,
  call: CallPlace,
  work: () => Promise<T>,
): Promise<T> {
  const mark = async (phase: "begin" | "end") => {
    const manifest = await capture(root, store);
    await store.append({
      at: new Date().toISOString(),
      session: call.session,
      run: call.run,
      turn: call.turn,
      call: call.callId,
      phase,
      manifest: manifest.id,
    });
  };
  await mark("begin");
  try {
    return await work();
  } finally {
    await mark("end");
  }
}

/** The tool host with its changes bracketed. A tool that cannot change anything is not bracketed at all. */
export function withSnapshots(
  host: ToolHost,
  options: { readonly root: string; readonly store: Store },
): ToolHost {
  const { root, store } = options;
  return {
    get tools() {
      return host.tools;
    },
    plan: (call, signal) => host.plan(call, signal),
    run(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
      if (!call.tool.changes) return host.run(call, signal);
      return bracketed(
        root,
        store,
        {
          session: call.contract.session_id,
          run: call.contract.run_id,
          turn: call.turn,
          callId: call.callId,
        },
        () => host.run(call, signal),
      );
    },
    ...(host.probe === undefined ? {} : { probe: host.probe.bind(host) }),
  };
}

async function exists(file: string): Promise<boolean> {
  return (await lstatOrNull(file)) !== null;
}

async function lstatOrNull(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return null;
    throw error;
  }
}

/** The system's code of a failure, such as EEXIST or ENOENT. */
function errnoOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

/** Whether a program with this ID runs on this computer. */
function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoOf(error) === "EPERM";
  }
}
