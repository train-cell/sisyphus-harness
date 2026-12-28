/**
 * `/name words` as a goal: a text of the project or of the person, sent by its name (plan §7.7). The name counts exactly. When both have
 * one with that name and they differ, the person says which one.
 */
import {
  type FoundCommand,
  type FoundSkill,
  type ProjectSetup,
  readOwn,
  readProject,
  skillText,
  withArguments,
} from "@harness/importers";
import { namesIn } from "@harness/mcp";
import { UsageError } from "../errors.ts";
import { withoutPictures } from "./pasted.ts";

/** An accent can be a sign of its own (`\p{M}`). */
const CALL = /^\/(?:(own|project):)?([\p{L}\p{N}_][\p{L}\p{M}\p{N}_.:-]*)(?:\s+(.*))?$/su;

/** Whether a goal names a text. One that does has its instructions already. */
export const isCall = (goal: string): boolean => CALL.test(goal);

interface Home {
  readonly name: "own" | "project";
  readonly root: string;
  readonly setup: ProjectSetup;
}
interface Named {
  readonly home: Home;
  readonly thing: FoundCommand | FoundSkill;
}

export interface Spelled {
  /** What the person has typed, and below it the text that it stands for. */
  readonly goal: string;
  /** Where the text is from, for the person. Null when the goal names nothing. */
  readonly from: string | null;
}

/** Which servers the run of these words has. */
export interface ServersOfRun {
  /** Why it has none at all. Null when it has them. */
  readonly none: string | null;
  readonly off: readonly string[];
}

export async function spelledOut(
  goal: string,
  project: Home,
  own: Home,
  servers: ServersOfRun = { none: null, off: [] },
): Promise<Spelled> {
  const [, wanted, typed = "", words = ""] = CALL.exec(goal) ?? [];
  if (typed === "") return { goal, from: null };
  const name = typed.normalize("NFC");
  const homes = [project, own].filter((home) => wanted === undefined || home.name === wanted);
  const found = homes.flatMap((home) => oneOf(home, name));
  const [first, second] = found;
  if (first === undefined) {
    if (wanted === undefined && isOfServer(goal, name, homes, servers)) return { goal, from: null };
    throw new UsageError(nothing(name, homes));
  }
  if (second !== undefined && second.thing.sha256 !== first.thing.sha256) {
    throw new UsageError(
      `/${name} is in this project and among your own, and they differ. Say /project:${name} or /own:${name}`,
    );
  }
  return { goal: `${goal}\n\n${await textFor(first, words)}`, from: placeOf(first) };
}

/**
 * `server:name`: a prompt or a skill of a server that is set up here (plan M1.5). Only the server knows its names, so the run asks it. What is
 * known before is told before: nothing is paid for words that no run can fill.
 */
function isOfServer(
  goal: string,
  name: string,
  homes: readonly Home[],
  { none, off }: ServersOfRun,
): boolean {
  const names = homes.flatMap(({ setup }) => setup.servers.map(({ settings }) => settings.name));
  const { start } = namesIn(goal, names);
  if (start === null) return false;
  const why = off.includes(start.server) ? `the server ${start.server} is off for this run` : none;
  if (why !== null) throw new UsageError(`${why}, so /${name} is not there`);
  return true;
}

/** `/NAME` as the text of the project or of the person that has this name. */
export async function spelledIn(
  text: string,
  root: string,
  appHome: string,
  servers?: ServersOfRun,
): Promise<Spelled> {
  return spelledOut(
    text,
    { name: "project", root, setup: await readProject(root) },
    { name: "own", root: appHome, setup: await readOwn(appHome) },
    servers,
  );
}

/** A command before a skill, as a person who writes a command for a skill wants it. */
function oneOf(home: Home, name: string): Named[] {
  const { commands, skills } = home.setup;
  const thing =
    commands.find((command) => command.name === name) ?? skills.find((one) => one.name === name);
  return thing === undefined ? [] : [{ home, thing }];
}

const isCommand = (thing: Named["thing"]): thing is FoundCommand => "body" in thing;

const placeOf = ({ home, thing }: Named): string =>
  `${isCommand(thing) ? thing.path : thing.folder} (${home.name === "own" ? "your own" : "of the project"})`;

async function textFor({ home, thing }: Named, words: string): Promise<string> {
  if (isCommand(thing)) return withArguments({ body: withoutPictures(thing.body) }, words);
  const text = await skillText(home.root, thing);
  if (text === null)
    throw new UsageError(`the skill ${thing.name} has changed just now. Try again`);
  const where =
    home.name === "own"
      ? "Its other files cannot be read here."
      : `Its other files are in ${thing.folder}.`;
  return withArguments(
    { body: `Use the skill "${thing.name}" for this. ${where}\n\n${withoutPictures(text)}` },
    words,
  );
}

function nothing(name: string, homes: readonly Home[]): string {
  const names = homes.flatMap(({ setup }) =>
    [...setup.commands, ...setup.skills].map((thing) => `/${thing.name}`),
  );
  const list = [...new Set(names)].sort();
  return list.length === 0
    ? `there is no /${name} here, and no other one. A goal that begins with / names a command of the project`
    : `there is no /${name} here. There are: ${list.join(", ")}`;
}
