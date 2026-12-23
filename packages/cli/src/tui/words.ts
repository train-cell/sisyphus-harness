/** What the words of the person stand for: texts of the project and of their own that have a name, and the contract of a waiting task. */
import { type ProjectSetup, readOwn, readProject } from "@harness/importers";
import { oneLine } from "@harness/tools/text";
import type { Io } from "../io.ts";
import type { Caps } from "../work/budget.ts";
import { checksFor, testCommandOf } from "../work/checks.ts";
import { contractOf, type Mode } from "../work/contract.ts";
import { type Spelled, spelledOut } from "../work/named.ts";
import { projectAt } from "../work/project.ts";
import type { OwnText } from "./slash.ts";
import type { Contract } from "./task.ts";

/** `/NAME` as the text of the project or of the person that has this name. */
export async function spelledIn(text: string, root: string, appHome: string): Promise<Spelled> {
  return spelledOut(
    text,
    { name: "project", root, setup: await readProject(root) },
    { name: "own", root: appHome, setup: await readOwn(appHome) },
  );
}

/** Every text that can be sent by its name. */
export async function textsOf(root: string | undefined, appHome: string): Promise<OwnText[]> {
  const own = await readOwn(appHome);
  const project = root === undefined ? null : await readProject(root);
  const of = (setup: ProjectSetup, home: OwnText["home"]): OwnText[] =>
    [...setup.commands, ...setup.skills].map(({ name, description }) => ({
      name,
      description: oneLine(description ?? "", 120),
      home,
    }));
  return [...(project === null ? [] : of(project, "project")), ...of(own, "own")];
}

export interface Waiting {
  readonly text: string;
  readonly runId: string;
  readonly sessionId: string;
  readonly last: Contract;
  readonly mode: Mode;
  readonly caps: Caps;
}

/** The words of a message give no right. All but the goal is from the conversation, or from what the person has chosen here. */
export async function contractFor(
  { text, runId, sessionId, last, mode, caps }: Waiting,
  env: Io["env"],
  appHome: string,
): Promise<Contract> {
  const { root } = last.project;
  const { goal } = await spelledIn(text, root, appHome);
  return contractOf({
    runId,
    sessionId,
    project: { ...(await projectAt(root, env)), ref: last.project },
    goal,
    mode,
    checks:
      mode === last.mode ? last.acceptance_checks : checksFor(mode, [], await testCommandOf(root)),
    privacy: last.privacy,
    caps,
    scope: last.mode === "plan" ? [] : last.editable_scope,
    hasServers: last.tool_classes.includes("mcp"),
  });
}
