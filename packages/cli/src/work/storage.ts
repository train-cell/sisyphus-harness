/**
 * The folders that the harness keeps under its home, for the page of the files (`GET /storage`): each row is a path under the home, its
 * size, and whether it may go. The count runs on a thread of its own, is bounded in time and in files, and never follows a link: a link
 * counts with its own size. Words of each row are on the page, under the same key as its `id`.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

/** `may`: the person may delete it by hand. `never`: the harness needs it, or the person's own settings are in it. */
export type StorageMay = "may" | "never";

export interface StorageRow {
  /** The key of the row: the page's words are under it. */
  readonly id: string;
  /** The path under the home, with slashes. Never leaves the home. */
  readonly path: string;
  readonly may: StorageMay;
}

export const STORAGE_ROWS: readonly StorageRow[] = [
  { id: "config", path: "config", may: "never" },
  { id: "memory", path: "memory", may: "never" },
  { id: "skills", path: "skills", may: "never" },
  { id: "instructions", path: "instructions", may: "never" },
  { id: "commands", path: "commands", may: "never" },
  { id: "hooks", path: "hooks", may: "never" },
  { id: "rules", path: "rules", may: "never" },
  { id: "profiles", path: "profiles", may: "never" },
  { id: "store", path: "store", may: "never" },
  { id: "candidates", path: "candidates", may: "never" },
  { id: "secrets", path: "secrets", may: "never" },
  { id: "gateways", path: "gateways", may: "never" },
  { id: "evals", path: "evals", may: "never" },
  { id: "ledger", path: "state/ledger.sqlite", may: "never" },
  { id: "backups", path: "state/backups", may: "may" },
  { id: "logs", path: "logs", may: "may" },
  { id: "run", path: "run", may: "never" },
  { id: "voice_tmp", path: "plugins/voice/tmp", may: "may" },
];

/** The limits of one count: files and time, for each folder of the table together. */
export interface Caps {
  readonly maxFiles: number;
  readonly maxMs: number;
}

/** The limits of the page: at most this many files for each folder, and two seconds for all of them together. */
export const STORAGE_CAPS: Caps = { maxFiles: 50_000, maxMs: 2_000 };

/** How long after the time cap the count may still answer before it is called late. */
const LATE_MS = 1_000;

/** What one walk found. `late` when the thread did not answer in time, so the page says "not counted in time". */
export interface Counted {
  readonly bytes: number;
  readonly files: number;
  readonly complete: boolean;
  readonly exists: boolean;
  readonly late: boolean;
}

const LATE: Counted = { bytes: 0, files: 0, complete: false, exists: true, late: true };

/**
 * The walk, as the source of a worker that runs without TypeScript: plain Node code. It asks lstat for each entry, so a link is counted
 * with its own size and never followed. It stops at the file cap and at the deadline, and says so in `complete`.
 */
const WALKER = `
const { lstatSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");
const { roots, maxFiles, deadline } = workerData;
const counted = roots.map((root) => {
  try { lstatSync(root); } catch { return { bytes: 0, files: 0, complete: true, exists: false, late: false }; }
  let bytes = 0;
  let files = 0;
  let complete = true;
  const stack = [root];
  while (stack.length > 0) {
    if (Date.now() >= deadline || files >= maxFiles) { complete = false; break; }
    const path = stack.pop();
    let entry;
    try { entry = lstatSync(path); } catch { continue; }
    if (entry.isDirectory()) {
      let names = [];
      try { names = readdirSync(path); } catch { continue; }
      for (const name of names) stack.push(join(path, name));
      continue;
    }
    files += 1;
    bytes += entry.size;
  }
  return { bytes, files, complete, exists: true, late: false };
});
parentPort.postMessage(counted);
`;

/**
 * Counts each folder on a worker thread, so that the main thread (and the other pages) keep answering while a large folder is counted.
 * The answer comes once for all the folders; a thread that does not answer in time gives `late` for every one of them.
 */
export function walkSizes(roots: readonly string[], caps: Caps): Promise<Counted[]> {
  const deadline = Date.now() + caps.maxMs;
  return new Promise((done) => {
    const worker = new Worker(WALKER, {
      eval: true,
      workerData: { roots: [...roots], maxFiles: caps.maxFiles, deadline },
    });
    const late = setTimeout(() => {
      void worker.terminate();
      done(roots.map(() => LATE));
    }, caps.maxMs + LATE_MS);
    const finish = (value: Counted[]) => {
      clearTimeout(late);
      done(value);
    };
    worker.once("message", (value: Counted[]) => {
      finish(value);
      void worker.terminate();
    });
    worker.once("error", () => finish(roots.map(() => LATE)));
    worker.once("exit", () => finish(roots.map(() => LATE)));
  });
}

export type StorageState = "missing" | "counted" | "partly" | "late";

export interface StorageCount {
  readonly id: string;
  readonly path: string;
  readonly may: StorageMay;
  readonly state: StorageState;
  readonly bytes: number;
  readonly files: number;
}

export interface Backup {
  /** The path under the home, with slashes. */
  readonly path: string;
  /** The time of the copy, in milliseconds, as the name of the copy says it. */
  readonly at_ms: number;
  readonly bytes: number;
}

export interface StorageAnswer {
  readonly rows: readonly StorageCount[];
  /** The newest copy of the ledger, or null when there is none. */
  readonly backup: Backup | null;
  /** True when every folder is counted in full, or is missing. */
  readonly complete: boolean;
}

const BACKUP = /^ledger-v\d+-(\d+)-[0-9a-f]+\.sqlite$/;

/** The newest copy of the ledger in `state/backups`, by the time its name carries. Other names are not copies. */
export function newestBackup(appHome: string): Backup | null {
  const folder = join(appHome, "state", "backups");
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  let best: Backup | null = null;
  for (const name of names) {
    const match = BACKUP.exec(name);
    if (match === null) continue;
    const at = Number(match[1]);
    if (best !== null && best.at_ms >= at) continue;
    let entry: ReturnType<typeof lstatSync>;
    try {
      entry = lstatSync(join(folder, name));
    } catch {
      continue;
    }
    if (!entry.isFile()) continue;
    best = { path: `state/backups/${name}`, at_ms: at, bytes: entry.size };
  }
  return best;
}

/** The answer of `GET /storage`: each row of the table with its size, and the newest copy of the ledger. */
export async function storageOf(
  appHome: string,
  caps: Caps = STORAGE_CAPS,
): Promise<StorageAnswer> {
  const counted = await walkSizes(
    STORAGE_ROWS.map(({ path }) => join(appHome, path)),
    caps,
  );
  const rows = STORAGE_ROWS.map((row, i) => {
    const one = counted[i] ?? LATE;
    return {
      id: row.id,
      path: row.path,
      may: row.may,
      state: stateOf(one),
      bytes: one.bytes,
      files: one.files,
    } satisfies StorageCount;
  });
  return {
    rows,
    backup: newestBackup(appHome),
    complete: rows.every(({ state }) => state === "counted" || state === "missing"),
  };
}

function stateOf(one: Counted): StorageState {
  if (!one.exists) return "missing";
  if (one.late) return "late";
  return one.complete ? "counted" : "partly";
}
