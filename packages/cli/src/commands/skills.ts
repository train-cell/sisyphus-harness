/** `skills`, `skills lock NAME` and `skills unlock NAME` (plan §7.7, §10.7). */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { lockText, skillsText } from "../show/skills.ts";
import { chooseProject } from "../work/choose.ts";
import { lockSkill, skillsFor } from "../work/skills.ts";

const run = BRAND.command;
const PROJECT = { project: { type: "string", short: "C" } } as const;
const PROJECT_HELP =
  "  -C, --project DIR   the project whose skills count too (the folder you are in)";

const rootOf = async (invocation: Invocation): Promise<string> =>
  (await chooseProject(invocation, textOf(invocation.given, "project"), "")).ref.root;

export const skills: Command = {
  name: "skills",
  places: [],
  options: PROJECT,
  summary: "the skills: where each is from, what its line costs, and when it was last used",
  help: `The list of a run names only the skills of the project, and that is what a line costs in each request, as an estimate. The text of a
skill of the harness goes along when it fits a task and skills.fitting is on. One of your own goes along when you write /NAME.
What was used is counted while evolve.observe is on, and never for the files of a project.
${run} skills lock NAME keeps the harness from proposing a change of one.
${PROJECT_HELP}`,
  async run(invocation) {
    const { output, kernel, look } = invocation;
    const found = await skillsFor(kernel, await rootOf(invocation));
    output.result(found, () => skillsText(found, look));
    return EXIT.success;
  },
};

export const skillsList: Command = { ...skills, name: "skills list" };

export const skillsLock = locking(
  true,
  "keep the harness from proposing a change of a skill",
  `The harness proposes no other words, no lesson and no merge for a locked skill, and does not put it away. A proposal that was there
before stays until you answer it. It is the same mark as a pin on the page, and ${run} skills unlock NAME takes it away.`,
);
export const skillsUnlock = locking(
  false,
  "let the harness propose changes of a skill again",
  "Nothing changes by itself: a proposal still goes its usual way, through its trial and your yes.",
);

function locking(isLocked: boolean, summary: string, help: string): Command {
  return {
    name: `skills ${isLocked ? "lock" : "unlock"}`,
    places: ["NAME"],
    options: PROJECT,
    summary,
    help: `NAME is the name of the skill or its ID, as ${run} skills shows it.
${help}
${PROJECT_HELP}`,
    run: (invocation) => locked(invocation, isLocked),
  };
}

async function locked(invocation: Invocation, isLocked: boolean): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  // The memory program asks a kernel that is there, and starts none.
  await kernel.system();
  const root = await rootOf(invocation);
  const { skill, name } = await lockSkill(kernel, root, given.places[0] ?? "", isLocked);
  output.result({ skill, is_locked: isLocked }, () => lockText(name, isLocked, look));
  return EXIT.success;
}
