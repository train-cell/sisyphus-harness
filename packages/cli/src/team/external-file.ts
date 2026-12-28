/**
 * `$APP_HOME/config/external.json`: the programs of others that the owner has switched on as workers (plan §8.6). `external on` writes it
 * after a yes at the terminal, and no run can reach it. It has the place of the program and no word about its sign-in. A file that is wrong
 * anywhere, or that somebody else can write, switches nothing on.
 */
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { EXTERNAL_WORKERS, type ExternalName, isExternal } from "@harness/orchestrator";
import { parseStrict } from "@harness/protocol";
import { UsageError } from "../errors.ts";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { writePrivate } from "../private-file.ts";

export const EXTERNAL_FILE = "config/external.json";
const MOST_BYTES = 64 << 10;
/** The kernel lets no command run longer. */
export const MOST_MINUTES = 60;
export const USUAL_MINUTES = 20;

export interface SwitchedOn {
  /** The program that is started, wherever another one of this name lies. */
  readonly program: string;
  /** The most time that it gets for one part. */
  readonly minutes: number;
  /** The day of the notice to which the owner has said yes. */
  readonly agreed: string;
}

export type ExternalFile = ReadonlyMap<ExternalName, SwitchedOn>;

export async function readExternal(appHome: string): Promise<ExternalFile> {
  const place = join(appHome, EXTERNAL_FILE);
  try {
    const { uid, mode, size } = await lstat(place).then((found) => {
      if (found.isFile()) return found;
      throw wrong("it is no regular file");
    });
    if (uid !== process.getuid?.() || (mode & 0o022) !== 0)
      throw wrong("others can change it. Only you may");
    if (size > MOST_BYTES) throw wrong("it is too long");
    return externalIn(await readFile(place, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
}

export function externalIn(text: string): ExternalFile {
  let value: unknown;
  try {
    value = parseStrict(text, MOST_BYTES);
  } catch {
    throw wrong("it is no JSON, or it has a name twice"); // intentionally ignored: where exactly helps nobody
  }
  const { workers } = members(value, "the file", ["workers"]);
  return new Map(
    Object.entries(members(workers ?? {}, "workers", EXTERNAL_WORKERS)).map(([name, one]) => {
      if (!isExternal(name)) throw wrong(`there is no worker ${name}`);
      return [name, workerIn(one, name)] as const;
    }),
  );
}

function workerIn(value: unknown, name: string): SwitchedOn {
  const { program, minutes, agreed } = members(value, name, ["program", "minutes", "agreed"]);
  if (typeof program !== "string" || !isAbsolute(program))
    throw wrong(`${name}: program is the whole path of the program`);
  if (typeof minutes !== "number" || minutes <= 0 || minutes > MOST_MINUTES)
    throw wrong(`${name}: minutes is a number above 0 and at most ${MOST_MINUTES}`);
  if (typeof agreed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(agreed))
    throw wrong(`${name}: agreed is the day of the notice to which you have said yes`);
  return { program, minutes, agreed };
}

export const writeExternal = (appHome: string, file: ExternalFile): Promise<void> =>
  writePrivate(
    join(appHome, EXTERNAL_FILE),
    `${JSON.stringify({ workers: Object.fromEntries(file) }, null, 2)}\n`,
  );

/**
 * Changes the file as a whole, in a turn of its own. The change gets the file as it is when the turn has begun, and the write goes only
 * when the file changed: no other change of the file comes between the read and the write.
 */
export async function changeExternal(
  kernel: Pick<KernelDoor, "appHome" | "system">,
  change: (file: ExternalFile) => ExternalFile | Promise<ExternalFile>,
): Promise<ExternalFile> {
  return inTurn(kernel, EXTERNAL_FILE, async () => {
    const current = await readExternal(kernel.appHome);
    const next = await change(current);
    if (next !== current) await writeExternal(kernel.appHome, next);
    return next;
  });
}

type Values = { readonly [name: string]: unknown };

function members(value: unknown, what: string, known: readonly string[]): Values {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw wrong(`${what} is no object`);
  const odd = Object.keys(value).find((name) => !known.includes(name));
  if (odd !== undefined) throw wrong(`${what} has "${odd}", which nobody knows`);
  return value as Values;
}

const wrong = (why: string) =>
  new UsageError(`${EXTERNAL_FILE} cannot be used, so no program of others is a worker: ${why}`);
