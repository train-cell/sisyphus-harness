/**
 * What `learn`, `learn yes` and `skills archive|restore` do with a skill that the distillation has found (plan §9.4): they show that it waits, take
 * the yes to exactly the text on the screen, and take it out again. Nothing of it is used without that yes.
 */
import { BRAND } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { mustAgree } from "../history/ask.ts";
import { languageOf } from "../history/language.ts";
import { type TaughtWords, taughtWords } from "../history/taught-words.ts";
import { wordsIn } from "../history/words.ts";
import { fit, wrapped } from "../show/look.ts";
import { everySignInALine, everySignInLines } from "../show/signs.ts";
import { chooseProject } from "../work/choose.ts";
import { ManyProjects } from "../work/project.ts";
import {
  putInto,
  type Standing,
  standingIn,
  TAUGHT,
  type Taught,
  takeOut,
  taughtSkills,
} from "../work/taught.ts";

const run = BRAND.command;

export const isTaught = (artifact_id: string): boolean => artifact_id.startsWith(TAUGHT);
/** As `skills` names it, without its kind. */
const shortOf = ({ artifact_id }: Pick<Taught, "artifact_id">): string =>
  artifact_id.replace(/^skill\./u, "");
const yesTo = ({ artifact_id, sha256 }: Taught): string =>
  `  ${run} learn yes ${artifact_id} ${sha256}`;
const noTo = (one: Taught): string => `  ${run} skills archive ${shortOf(one)}`;

interface Waiting {
  readonly taught: Taught;
  /** What has its name in this project. */
  readonly taken: string | null;
}

/** The ones that this project has not. Where nobody works on one project, that is all of them. */
export async function waitingTaught(invocation: Invocation): Promise<Waiting[]> {
  const { kernel } = invocation;
  const all = await taughtSkills(await kernel.system(), kernel.appHome);
  if (all.length === 0) return [];
  const root = await rootOf(invocation).catch((error: unknown) => {
    if (error instanceof ManyProjects) return null;
    throw error;
  });
  const found: Waiting[] = [];
  for (const taught of all) {
    const standing: Standing | null = root === null ? null : await standingIn(root, taught);
    if (standing === null || standing.is === "free") found.push({ taught, taken: null });
    else if (standing.is === "taken") found.push({ taught, taken: standing.at });
  }
  return found;
}

export function taughtLines(waiting: readonly Waiting[], { io, look }: Invocation): string[] {
  if (waiting.length === 0) return [];
  const words = taughtWords(languageOf(io.env));
  return [
    "",
    wrapped(words.waiting(waiting.length), look.width),
    ...waiting.flatMap(({ taught, taken }) => [
      fit(`  ${everySignInALine(`${taught.name}: ${taught.description}`)}`, look.width),
      ...(taken === null
        ? [`  ${yesTo(taught)}`]
        : [
            wrapped(`${words.taken(everySignInALine(taken))}. ${words.noMore}`, look.width, "    "),
            `  ${noTo(taught)}`,
          ]),
    ]),
  ];
}

/** `learn yes ARTIFACT DIGEST` for such a skill. The digest is the one of the text and its proof. */
export async function taughtYes(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [artifact_id = "", digest = ""] = given.places;
  const language = languageOf(io.env);
  const words = taughtWords(language);
  const taught = (await taughtSkills(await kernel.system(), kernel.appHome)).find(
    (one) => one.artifact_id === artifact_id && one.sha256 === digest,
  );
  if (taught === undefined)
    throw new UsageError(words.unknown(everySignInALine(`${artifact_id} ${digest}`)));
  const root = await rootOf(invocation);
  const { is, at } = await standingIn(root, taught);
  if (is === "taken") throw new UsageError(words.taken(everySignInALine(at)));
  if (is !== "free") throw new UsageError(words.isHere(everySignInALine(at)));
  const shown = [
    look.strong(everySignInALine(`${taught.name}: ${taught.description}`)),
    ...aboutIt(taught, words).map((line) => wrapped(line, look.width)),
    wrapped(words.goesTo(everySignInALine(`${root}/${at}`)), look.width),
    "",
    look.strong(words.text),
    everySignInLines(taught.text),
  ];
  await mustAgree(invocation, shown.join("\n"), words.ask, {
    ...wordsIn(language),
    addYes: words.atTerminal,
    unchanged: `${words.unchanged}\n${noTo(taught)}`,
  });
  await putInto(root, taught, io.interrupted);
  output.result({ artifact_id, sha256: digest, name: taught.name, to: at }, () =>
    [
      look.good(wrapped(`✓ ${words.isIn(taught.name)}`, look.width)),
      wrapped(words.toGoBack, look.width),
      `  ${run} skills archive ${taught.name}`,
    ].join("\n"),
  );
  return EXIT.success;
}

function aboutIt({ proof }: Taught, words: TaughtWords): string[] {
  const { teacher, student, origin, level, like } = proof;
  const all = (tallies: Taught["proof"]["without"]): string =>
    words.of(
      tallies.reduce((sum, { solved }) => sum + solved, 0),
      tallies.reduce((sum, { runs }) => sum + runs, 0),
    );
  const outside = origin.from_outside;
  return [
    words.taughtBy(teacher, origin.run_id),
    words.tried(student.model_id ?? "?", all(proof.with_skill), all(proof.without)),
    ...(level === "live" ? [] : [words.aScript]),
    ...(outside.length === 0 ? [] : [words.outside(outside.join(", "))]),
    ...(like === null || like.length === 0 ? [] : [words.like(like.join(", "))]),
    words.noGate,
  ].map(everySignInALine);
}

/**
 * `skills archive NAME` for such a skill, or null when it is none. Its name means the copy in this project, which goes and leaves the skill waiting.
 * The name of its ID means the skill itself: then nobody hears of it any more.
 */
export async function putAwayTaught(
  invocation: Invocation,
  root: string,
): Promise<ExitCode | null> {
  const { given, io, output, kernel, look } = invocation;
  const typed = given.places[0] ?? "";
  const words = taughtWords(languageOf(io.env));
  for (const taught of await taughtSkills(await kernel.system(), kernel.appHome)) {
    const isItself = [taught.artifact_id, shortOf(taught)].includes(typed);
    if (!isItself && taught.name !== typed) continue;
    const { is, at } = await standingIn(root, taught);
    if (!isItself && is !== "here" && is !== "changed") continue;
    if (is === "changed" && !isItself) throw new UsageError(words.isYours(everySignInALine(at)));
    if (is === "here") await takeOut(root, taught);
    const { artifact_id: skill, name } = taught;
    if (isItself) await (await kernel.owner()).call("store.disable_organ", { artifact_id: skill });
    output.result({ skill, is_away: isItself }, () =>
      isItself
        ? `${wrapped(words.isAway(name), look.width)}\n  ${run} skills restore ${shortOf(taught)}`
        : [
            wrapped(words.isOut(name), look.width),
            yesTo(taught),
            wrapped(words.noMore, look.width),
            noTo(taught),
          ].join("\n"),
    );
    return EXIT.success;
  }
  return null;
}

/** `skills restore NAME`: one that was put away waits again. It is in no project by that. */
export async function bringBackTaught(invocation: Invocation): Promise<ExitCode | null> {
  const { given, io, output, kernel, look } = invocation;
  const typed = given.places[0] ?? "";
  const skill = typed.startsWith("skill.") ? typed : `skill.${typed}`;
  if (!isTaught(skill)) return null;
  const words = taughtWords(languageOf(io.env));
  await (await kernel.owner()).call("store.enable_organ", { artifact_id: skill });
  const all = await taughtSkills(await kernel.system(), kernel.appHome);
  const taught = all.find(({ artifact_id }) => artifact_id === skill);
  output.result({ skill, is_away: false }, () =>
    taught === undefined
      ? skill
      : `${wrapped(words.isBack(taught.name), look.width)}\n${yesTo(taught)}`,
  );
  return EXIT.success;
}

const rootOf = async (invocation: Invocation): Promise<string> =>
  (await chooseProject(invocation, undefined, "")).ref.root;
