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
} as const;
export const IN_ENGLISH = {
  name: "in English",
  correction: "No, use yarn instead of npm.",
  lesson: "yarn",
  env: { LANG: "en_US.UTF-8" },
} as const;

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
export const withIt = (lesson: string) => [
  { ...bash(`${lesson} install`), when: { contains: lesson } },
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
