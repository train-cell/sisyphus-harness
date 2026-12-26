/**
 * What the harness keeps under its home, for the page of the files (`GET /storage`): each row is a folder or a file, its size, and whether
 * a person may delete it. The count runs on a thread of its own, is bounded in time and in files, and never follows a link: a link counts
 * with its own size. The words of a row are on the page, under the same key as its `id`.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { SiteStorage, SiteStoragePlace, SiteStorageRow } from "@harness/bff";
import { LIVE_BLUEPRINTS } from "../parts/live-blueprints.ts";
import { LIVE_HOOKS } from "../parts/live-hooks.ts";
import { PERSONA_FILE } from "./persona.ts";
import { SCRATCH } from "./scratch.ts";

export const STORAGE_ROWS: readonly SiteStoragePlace[] = [
  { id: "config", path: "config", may: "never" },
  { id: "persona", path: PERSONA_FILE, may: "never" },
  { id: "persona_before", path: "SOUL.previous.md", may: "never" },
  { id: "memory", path: "memory", may: "never" },
  { id: "skills", path: "skills", may: "never" },
  { id: "instructions", path: "instructions", may: "never" },
  { id: "commands", path: "commands", may: "never" },
  { id: "hooks", path: "hooks", may: "never" },
  { id: "profiles", path: "profiles", may: "never" },
  { id: "store", path: "store", may: "never" },
  // Copies of what the store has live, for the programs that read them. They are written again when they are gone.
  { id: "live_hooks", path: LIVE_HOOKS, may: "stopped" },
  { id: "live_blueprints", path: LIVE_BLUEPRINTS, may: "stopped" },
  { id: "candidates", path: "candidates", may: "never" },
  { id: "secrets", path: "secrets", may: "never" },
  { id: "evals", path: "evals", may: "never" },
  // The whole folder: the files beside the ledger have its last changes, and without them those are gone.
  { id: "ledger", path: "state", may: "never" },
  { id: "backups", path: "state/backups", may: "older" },
  { id: "run", path: "run", may: "never" },
  { id: "logs", path: "logs", may: "stopped" },
  { id: "recordings", path: "recordings", may: "stopped" },
  { id: "scratch", path: SCRATCH, may: "stopped" },
  { id: "cache", path: "cache", may: "stopped" },
  { id: "voice_tmp", path: "plugins/voice/tmp", may: "stopped" },
];

/** The limits of one count: files for each row, and time for all of them together. */
export interface Caps {
  readonly maxFiles: number;
  readonly maxMs: number;
}

export const STORAGE_CAPS: Caps = { maxFiles: 50_000, maxMs: 2_000 };

/** How long after the time cap the count may still answer before it is called late. */
const LATE_MS = 1_000;

/** So many names without a row are listed at the most. */
const MOST_OTHERS = 50;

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
 * with its own size and never followed. The roots take turns, so that a very large one leaves time for the others. A root that lies in
 * another one is counted only as itself. What cannot be read, the file cap and the deadline make a count that is not `complete`.
 */
const WALKER = `
const { lstatSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");
const { roots, maxFiles, maxMs } = workerData;
const TURN = 200;
const deadline = Date.now() + maxMs;
const own = new Set(roots);
const isGone = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";
const walks = roots.map((root) => {
  const walk = { bytes: 0, files: 0, complete: true, exists: true, stack: [root] };
  try { lstatSync(root); } catch (error) {
    walk.exists = !isGone(error);
    walk.complete = !walk.exists;
    walk.stack = [];
  }
  return walk;
});
const step = (walk) => {
  const path = walk.stack.pop();
  try {
    const entry = lstatSync(path);
    if (entry.isDirectory()) {
      for (const name of readdirSync(path)) {
        const below = join(path, name);
        if (!own.has(below)) walk.stack.push(below);
      }
      return;
    }
    walk.files += 1;
    walk.bytes += entry.size;
  } catch (error) {
    if (!isGone(error)) walk.complete = false;
  }
};
let isWorking = true;
while (isWorking) {
  isWorking = false;
  for (const walk of walks) {
    for (let i = 0; i < TURN && walk.stack.length > 0; i += 1) {
      if (Date.now() >= deadline || walk.files >= maxFiles) { walk.complete = false; walk.stack = []; break; }
      step(walk);
    }
    if (walk.stack.length > 0) isWorking = true;
  }
}
parentPort.postMessage(walks.map(({ bytes, files, complete, exists }) => ({ bytes, files, complete, exists, late: false })));
`;

/**
 * Counts each root on a worker thread, so that the main thread (and the other pages) keep answering while a large folder is counted.
 * The answer comes once for all of them; a thread that does not answer in time gives `late` for every one.
 */
export function walkSizes(roots: readonly string[], caps: Caps): Promise<Counted[]> {
  return new Promise((done) => {
    const worker = new Worker(WALKER, { eval: true, workerData: { roots: [...roots], ...caps } });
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

const BACKUP = /^ledger-v\d+-(\d+)-[0-9a-f]+\.sqlite$/;

/** The names in a folder, or none when it is not there. A folder that is there and cannot be read is an error. */
function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The newest copy of the ledger in `state/backups`, by the time that its name carries. Other names are not copies. */
export function newestBackup(appHome: string): SiteStorage["backup"] {
  const folder = join(appHome, "state", "backups");
  let best: SiteStorage["backup"] = null;
  for (const name of namesIn(folder)) {
    const at_ms = Number(BACKUP.exec(name)?.[1] ?? Number.NaN);
    if (Number.isNaN(at_ms) || (best !== null && best.at_ms >= at_ms)) continue;
    const entry = lstatSync(join(folder, name), { throwIfNoEntry: false });
    if (entry?.isFile()) best = { path: `state/backups/${name}`, at_ms, bytes: entry.size };
  }
  return best;
}

/** What lies in the home and has no row: the table can be older than what is there, and the page must not hide it. */
function othersIn(appHome: string, folder = ""): string[] {
  return namesIn(join(appHome, folder))
    .map((name) => (folder === "" ? name : `${folder}/${name}`))
    .sort()
    .flatMap((path) => {
      if (STORAGE_ROWS.some((row) => row.path === path)) return [];
      return STORAGE_ROWS.some((row) => row.path.startsWith(`${path}/`))
        ? othersIn(appHome, path)
        : [path];
    });
}

/** The answer of `GET /storage`. */
export async function storageOf(appHome: string, caps: Caps = STORAGE_CAPS): Promise<SiteStorage> {
  const counted = await walkSizes(
    STORAGE_ROWS.map(({ path }) => join(appHome, path)),
    caps,
  );
  const rows = STORAGE_ROWS.map((row, i): SiteStorageRow => {
    const { bytes, files, ...one } = counted[i] ?? LATE;
    return { ...row, state: stateOf(one), bytes, files };
  });
  return {
    rows,
    others: othersIn(appHome).slice(0, MOST_OTHERS),
    backup: newestBackup(appHome),
    complete: rows.every(({ state }) => state === "counted" || state === "missing"),
  };
}

function stateOf({
  exists,
  late,
  complete,
}: Pick<Counted, "exists" | "late" | "complete">): SiteStorageRow["state"] {
  if (!exists) return "missing";
  if (late) return "late";
  return complete ? "counted" : "partly";
}
