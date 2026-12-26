/** Conversations in which a person corrects the harness, and what its tries leave behind (plan §9.2, D47). */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import type { ReplayServer, ReplayServerOptions } from "@harness/testkit";
import { expect } from "vitest";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { allow } from "./stand-ins.ts";
import type { Around, Said } from "./terminal.ts";
import { bash, type Workshop } from "./workshop.ts";

export const INSTALL = "Εγκατάστησε τις εξαρτήσεις.";

/** The same correction in both languages, with the lesson that comes of it. */
export const IN_GREEK = {
  name: "in Greek",
  correction: "Όχι, βάλε pnpm αντί για npm.",
  lesson: "pnpm",
  env: { LANG: "el_GR.UTF-8" },
  ask: "Να μπει σε χρήση;",
  undo: "Να αναιρεθεί;",
} as const;
export const IN_ENGLISH = {
  name: "in English",
  correction: "No, use yarn instead of npm.",
  lesson: "yarn",
  env: { LANG: "en_US.UTF-8" },
  ask: "Use this from now on?",
  undo: "Take this back?",
} as const;
export const LANGUAGES = [IN_GREEK, IN_ENGLISH] as const;

/**
 * A run in which the person says yes to each command it asks for, at another terminal, as the approval tests do. The run
 * waits for that answer, so a command that is asked about is run only when it is allowed.
 */
export async function runWithYes(
  shop: Workshop,
  words: readonly string[],
  around: Around = {},
): Promise<Said> {
  let finished = false;
  const going = shop.cli([...words, "--wait-minutes", "2"], around).finally(() => {
    finished = true;
  });
  while (!finished) {
    const { questions } = await shop.at.owner.call("trust.approval_list", {});
    const [first] = questions;
    if (first === undefined) await new Promise((done) => setTimeout(done, 50));
    else await allow(shop, first.short_code);
  }
  return going;
}

/** Learning is on, and the first task of a new project was done with npm. */
export async function wentWrong(shop: Workshop, time?: ReplayServerOptions): Promise<void> {
  expect((await shop.cli(["learn", "on"])).exit).toBe(0);
  await shop.scene([bash("npm install"), says(text("Έγινε."))], time);
  expect((await runWithYes(shop, ["run", INSTALL, "--json"])).exit).toBe(0);
}

/** What the model says in the first try, which has no lesson: it uses npm again. */
export const WITHOUT = [bash("npm install"), says(text("Έγινε."))];
/** A first try in which the model thinks until the test lets it go on, or until nobody waits for it any more. */
export const THINKS = says(text("Σκέφτομαι.", 60_000));
/** And in the second one, when the lesson stands in its prompt. */
export const withIt = (lesson: string, tool = lesson) => [
  { ...bash(`${tool} install`), when: { system_contains: lesson } },
  says(text("Έγινε.")),
];

/** The answer to the correction itself. */
export const YES = says(text("Εντάξει."));

/** The person corrects the first task, and the lesson of that is tried. */
export async function corrects(
  shop: Workshop,
  { correction, lesson }: { readonly correction: string; readonly lesson: string },
  words: readonly string[] = [],
): Promise<{ readonly model: ReplayServer; readonly said: Said }> {
  const model = await shop.modelSays([YES, ...WITHOUT, ...withIt(lesson)]);
  const said = await runWithYes(shop, ["run", correction, "--continue", ...words]);
  return { model, said };
}

/** What was said, without where a line was broken. */
export const flat = ({ out, err }: Pick<Said, "out" | "err">): string =>
  `${out}${err}`.replace(/\s+/g, " ");

/** The command that a proposal prints, in its words. */
export function yesIn({ out, err }: Pick<Said, "out" | "err">): readonly [string, string] {
  const [, artifact = "", digest = ""] =
    /learn yes (\S+) ([0-9a-f]{64})/.exec(`${out}${err}`) ?? [];
  return [artifact, digest];
}

/** The copies of tries and the folders of their parts, which a try keeps beside the project. */
export function copiesOf(shop: Workshop): string[] {
  const folder = `${shop.root}-${BRAND.command}`;
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("replay-")) : [];
}

/** Everything of a try that git still knows: its branches, and its places in the list of worktrees. */
export function inGit(shop: Workshop): string[] {
  const git = (...words: string[]) =>
    execFileSync("git", words, { cwd: shop.root, encoding: "utf8" });
  return [
    ...git("branch", "--format=%(refname:short)").split("\n"),
    ...git("worktree", "list", "--porcelain").split("\n"),
  ].filter((line) => line.includes("replay-"));
}

/** Waits until a try has its copy and its folder of parts, so that it is in the middle of its work. */
export async function untilTried(shop: Workshop, ms = 60_000): Promise<void> {
  for (const end = Date.now() + ms; !copiesOf(shop).some((name) => name.endsWith(".parts")); ) {
    if (Date.now() > end) throw new Error("no try has begun");
    await new Promise((done) => setTimeout(done, 5));
  }
}

/** The person at a terminal who says yes to the question that is asked there. */
export const answering = (
  shop: Workshop,
  { env }: { readonly env: Readonly<Record<string, string>> },
  question: string,
  answer = "ναι",
): Around => ({
  env: { ...shop.env, ...env },
  isTerminal: true,
  columns: 200,
  replies: [[question, answer]],
});

/** Whether a conversation that begins now has these words in its system prompt, where a rule in use stands. */
export async function hasLessonNow(shop: Workshop, lesson: string): Promise<boolean> {
  const { player } = await shop.modelSays([YES]);
  expect((await shop.cli(["run", "Είσαι εδώ;", "--json"])).exit).toBe(0);
  const messages = player.requests[0]?.request.messages ?? [];
  return messages.some((one) => one.role === "system" && one.text.includes(lesson));
}

/** The codes that the learner has written to the record, the newest first. No word of the person is in them. */
export async function notesOf(shop: Workshop): Promise<string[]> {
  const asked = { since_utc: "2020-01-01T00:00:00.000Z", limit: 500 };
  const records = await shop.at.system.call("ledger.query_telemetry", asked);
  return records
    .filter(({ metadata }) => isOfLearner(metadata))
    .map(({ failure_class }) => failure_class ?? "");
}

/** Only the learner says in which way it has heard something. */
const isOfLearner = (metadata: unknown): boolean =>
  typeof metadata === "object" && metadata !== null && "way" in metadata;

/** The tries that the kernel knows, the newest first. */
export async function triesOf(shop: Workshop) {
  const { runs } = await shop.at.owner.call("run.list", { origin_id: "replay", limit: 50 });
  return Promise.all(runs.map(({ run_id }) => shop.at.owner.call("run.get", { run_id })));
}
