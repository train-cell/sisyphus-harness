/**
 * What has to be true before a program of somebody else gets a part of a task (plan §8.6): its owner has switched it on and knows the notice
 * of today, it is there, and the sandbox can start it. It is looked at before a task begins, and again before each start.
 */
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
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
  const [found, real] = [await lookAt(program), await realAt(program)];
  if (found?.isFile() !== true || real === null || !(await canStart(program)))
    return `${program} is not there, or it is no program`;
  for (const place of [program, real])
    if (await isInProject(dirname(place)))
      return `${program} lies in a project. A run could change it there, so it is no worker`;
  return null;
}

const canStart = (program: string): Promise<boolean> =>
  access(program, constants.X_OK).then(
    () => true,
    () => false,
  );

/** Which folders the owner would have to open, so that a command can read the program, or null. */
export async function closedText(program: string, file: SandboxFile): Promise<string | null> {
  const real = (await realAt(program)) ?? program;
  const closed = [...new Set([program, real].map((place) => dirname(place)))].filter(
    (folder) => !isOpenFor(file, folder),
  );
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
    ...new Set([...privacy.allowed_providers, ...names.map((name) => workerOf(name).provider)]),
  ];
  return {
    ...cast,
    chosen: { ...cast.chosen, privacy: { ...privacy, local_only: false, allowed_providers } },
  };
}
