/** What the words of the person stand for: texts of the project and of their own that have a name, and the contract of a waiting task. */
import { type ProjectSetup, readOwn, readProject } from "@harness/importers";
import { oneLine } from "@harness/tools/text";
import type { Io } from "../io.ts";
import type { Caps } from "../work/budget.ts";
import { checksFor, testCommandOf } from "../work/checks.ts";
import { type ContractParts, contractOf, type Mode } from "../work/contract.ts";
import { type ServersOfRun, type Spelled, spelledOut } from "../work/named.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import type { OwnText } from "./slash.ts";
import type { Contract } from "./task.ts";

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

/** Why the words for a run whose contract has no servers cannot name one. */
export const NO_SERVERS = "this conversation has no servers";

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
  /** What the conversation may change. A plan before it does not say that. */
  readonly scope: readonly string[];
  readonly mode: Mode;
  readonly caps: Caps;
  /** The tests of the project have to pass too when the person has named a smaller check. */
  readonly isWide: boolean;
}

/**
 * The words of a message give no right. All but the goal is from the conversation, from what the person has chosen here, or from the choice
 * of the model.
 */
export async function contractFor(
  { text, runId, sessionId, last, scope, mode, caps, isWide }: Waiting,
  around: {
    readonly env: Io["env"];
    readonly appHome: string;
    /** What the person has switched off for the tasks of the conversation. */
    readonly offServers: readonly string[];
    /** Who does it, and so to whom the words may go, and whether that model may use the browser or propose a job. */
    readonly choose: (
      goal: string,
    ) => Promise<Pick<ContractParts, "privacy" | "hasBrowser" | "mayPropose">>;
    /** The copy of the project, when the task works in one of its own. */
    readonly inCopy: (project: FoundProject) => Promise<FoundProject>;
  },
): Promise<Contract> {
  const { root } = last.project;
  const hasServers = last.tool_classes.includes("mcp");
  const servers = { none: hasServers ? null : NO_SERVERS, off: around.offServers };
  const { goal } = await spelledIn(text, root, around.appHome, servers);
  const chosen = await around.choose(goal);
  const found = { ...(await projectAt(root, around.env)), ref: last.project };
  const project = await around.inCopy(found);
  return contractOf({
    runId,
    sessionId,
    project,
    goal,
    mode,
    checks:
      mode === last.mode
        ? last.acceptance_checks
        : checksFor(mode, [], await testCommandOf(project.ref.root), isWide),
    ...chosen,
    caps,
    scope,
    hasServers,
  });
}
