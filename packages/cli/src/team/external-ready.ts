/**
 * What has to be true before a program of somebody else gets a part of a task (plan §8.6): its owner has switched it on and knows the notice
 * of today, it is there, and the sandbox can start it. It is looked at before a task begins, and again before each start.
 */
import { constants } from "node:fs";
import { access, readlink } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import {
  type ExternalName,
  isOn,
  NOT_YET,
  ORCHESTRATION_FLAGS,
  TERMS_READ,
  workerOf,
} from "@harness/orchestrator";
import { BRAND } from "@harness/protocol";
import { UsageError } from "../errors.ts";
import { lookAt, realAt } from "../look-at.ts";
import { count } from "../show/look.ts";
import type { FeatureFlag } from "../work/flags.ts";
import { isInProject, isOpenFor, readSandbox, type SandboxFile } from "../work/sandbox-file.ts";
import type { Cast } from "./cast.ts";
import { readExternal, type SwitchedOn } from "./external-file.ts";

export interface Door {
  readonly appHome: string;
  readonly rows: readonly FeatureFlag[];
  /** Of the model that does the task. Its row of the flag counts. */
  readonly modelId: string;
}

/** What the owner has written about it, or an error that says what is missing and what helps. */
export async function readyIn(
  { appHome, rows, modelId }: Door,
  name: ExternalName,
): Promise<SwitchedOn> {
  const on = (await readExternal(appHome)).get(name);
  const command = `${BRAND.command} external on ${name}`;
  if (on === undefined)
    throw new UsageError(
      `${name} is a program of ${workerOf(name).company}, and it is not switched on here. To read what that means, and then decide: ${command}`,
    );
  const { flag_id } = ORCHESTRATION_FLAGS.external;
  if (!isOn(ORCHESTRATION_FLAGS.external, modelId, rows))
    throw new UsageError(
      `${flag_id} is switched off. Switch it on with: ${BRAND.command} flags set ${flag_id} on`,
    );
  if (on.agreed !== TERMS_READ)
    throw new UsageError(
      `the notice about ${name} is another one since you have said yes to it (${on.agreed}). Read it with: ${command}`,
    );
  const problem =
    (await problemOf(on.program)) ?? (await closedText(on.program, await readSandbox(appHome)));
  if (problem !== null) throw new UsageError(problem);
  return on;
}

/** Why this file is no program that may be a worker, or null. */
export async function problemOf(program: string): Promise<string | null> {
  if ((await lookAt(program))?.isFile() !== true || !(await canStart(program)))
    return `${program} is not there, or it is no program`;
  for (const place of await wayTo(program))
    if (await isInProject(dirname(place)))
      return `${program} lies in a project. A run could change it there, so it is no worker`;
  return null;
}

const MOST_LINKS = 40;

/** Every place on the way from this name to its file. Whoever can change one of the links decides what starts. */
async function wayTo(program: string): Promise<readonly string[]> {
  const places = [program];
  let at = program;
  for (let links = 0; links < MOST_LINKS; links += 1) {
    const folder = await realAt(dirname(at));
    if (folder === null) break;
    at = join(folder, basename(at));
    places.push(at);
    const next = await readlink(at).catch(() => null); // intentionally ignored: it is no link, so the way ends here
    if (next === null) break;
    at = resolve(folder, next);
    places.push(at);
  }
  return [...new Set(places)];
}

/** Which file starts under this name now. The text is another one as soon as another file lies there, or this one was written again. */
export async function fileAt(program: string): Promise<string> {
  const found = await lookAt(program);
  const { dev, ino, size, mtimeMs } = found ?? {};
  return JSON.stringify([await realAt(program), dev, ino, size, mtimeMs]);
}

const canStart = (program: string): Promise<boolean> =>
  access(program, constants.X_OK).then(
    () => true,
    () => false,
  );

/** Which folders the owner would have to open, so that a command can read the program, or null. */
export async function closedText(program: string, file: SandboxFile): Promise<string | null> {
  const folders = new Set([dirname(program)]);
  // The sandbox knows a folder by its real name.
  for (const place of await wayTo(program))
    folders.add((await realAt(dirname(place))) ?? dirname(place));
  const closed = [...folders].filter((folder) => !isOpenFor(file, folder));
  return closed.length === 0
    ? null
    : `a command in the sandbox cannot read ${program}. Open its place with: ${BRAND.command} sandbox open ${closed.map(quoted).join(" ")}`;
}

const quoted = (folder: string): string =>
  /^[\w./+@-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", `'\\''`)}'`;

/** The program that this terminal finds by that name. */
export async function foundIn(
  variable: string | undefined,
  name: ExternalName,
): Promise<string | null> {
  for (const folder of (variable ?? "").split(delimiter)) {
    const place = join(folder, name);
    if (isAbsolute(folder) && (await lookAt(place))?.isFile() === true && (await canStart(place)))
      return place;
  }
  return null;
}

export interface OutsideWanted extends Door {
  /** Nothing of the task may leave this computer. */
  readonly localOnly: boolean;
  /** A command decides at the end. */
  readonly hasCheck: boolean;
  readonly note: (text: string) => void;
}

/** The cast with the programs of others to which the person has given parts. Everything that is missing is said before anything begins. */
export async function withOutside(cast: Cast, wanted: OutsideWanted): Promise<Cast> {
  const { plan } = cast.way;
  const parts = plan?.way === "parallel" ? (plan.parts ?? []) : [];
  const names = [...new Set(parts.flatMap(({ by }) => by ?? []))];
  if (names.length === 0) return cast;
  const { localOnly, hasCheck, note } = wanted;
  if (localOnly)
    throw new UsageError(
      `${names.join(" and ")} would send words of this task to another computer, and this work stays here`,
    );
  if (!hasCheck)
    throw new UsageError(
      "a part goes to a program of somebody else only when a command can say whether the work is good. Name one with --check",
    );
  for (const name of names) {
    const { program, minutes } = await readyIn(wanted, name);
    const { company } = workerOf(name);
    note(
      `${name} gets a part: ${program}, for at most ${count(minutes, "minute")}. What it reads of the project goes to ${company}. What it costs is not seen here, and the limits of this task do not hold it. You are asked before each start`,
    );
  }
  note(NOT_YET);
  const { privacy } = cast.chosen;
  const allowed_providers = [
    ...new Set([...openIn(cast), ...names.map((name) => workerOf(name).provider)]),
  ];
  return {
    ...cast,
    chosen: { ...cast.chosen, privacy: { ...privacy, local_only: false, allowed_providers } },
  };
}

/**
 * Where the rest of the task may go. The list of the owner can name models far away, and as long as the work stays on this computer that rule
 * alone keeps them closed. The program that gets a part needs another rule, so they are taken out.
 */
function openIn({ chosen, planner }: Cast): readonly string[] {
  const { privacy, model, choice } = chosen;
  if (!privacy.local_only) return privacy.allowed_providers;
  const here = new Set([
    model.provider.id,
    ...choice.eligible.flatMap(({ route }) => (route.isLocal ? [route.providerId] : [])),
    ...(planner === null ? [] : [planner.slice(0, planner.indexOf("/"))]),
  ]);
  return privacy.allowed_providers.filter((id) => here.has(id));
}
