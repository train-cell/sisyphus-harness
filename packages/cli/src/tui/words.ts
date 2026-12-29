/** What the words of the person stand for: texts of the project and of their own that have a name, and the contract of a waiting task. */
import { type ProjectSetup, readOwn, readProject } from "@harness/importers";
import { oneLine } from "@harness/tools/text";
import type { Io } from "../io.ts";
import { type Described, fewerKinds, goalOfCalled } from "../team/described.ts";
import type { Caps } from "../work/budget.ts";
import { checksFor, forGoal } from "../work/checks.ts";
import { type ContractParts, contractOf, type Mode } from "../work/contract.ts";
import { isOff, testsFor, withoutTests } from "../work/folder-gate.ts";
import { spelledIn } from "../work/named.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import type { OwnText } from "./slash.ts";
import type { Contract } from "./task.ts";

export { spelledIn };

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
  /** Whether the conversation has servers. The last task can have been one without. */
  readonly hasServers: boolean;
}

/**
 * The words of a message give no right. All but the goal is from the conversation, from what the person has chosen here, or from the choice
 * of the model.
 */
export async function contractFor(
  { text, runId, sessionId, last, scope, mode, caps, isWide, hasServers: ofTalk }: Waiting,
  around: {
    readonly env: Io["env"];
    readonly appHome: string;
    /** The project of the person, also when the conversation works in a copy of it. */
    readonly home: string;
    /** What the person has switched off for the tasks of the conversation. */
    readonly offServers: readonly string[];
    /** The helper of a file to whom the words give the task (`@NAME`), or null. */
    readonly called: (text: string) => Promise<Described | null>;
    /** Who does it, and so to whom the words may go, and whether that model may use the browser or propose a job. */
    readonly choose: (
      goal: string,
      called: Described | null,
    ) => Promise<Pick<ContractParts, "privacy" | "hasBrowser" | "mayPropose">>;
    /** The copy of the project, when the task works in one of its own. */
    readonly inCopy: (project: FoundProject) => Promise<FoundProject>;
  },
): Promise<Contract> {
  const { root } = last.project;
  const called = await around.called(text);
  const kinds = called === null ? undefined : fewerKinds(called, undefined);
  const hasServers = ofTalk && kinds === undefined;
  const servers = { none: hasServers ? null : NO_SERVERS, off: around.offServers };
  const goal =
    called === null
      ? (await spelledIn(text, root, around.appHome, servers)).goal
      : goalOfCalled(text, called);
  const chosen = await around.choose(goal, called);
  const found = { ...(await projectAt(root, around.env)), ref: last.project };
  const project = await around.inCopy(found);
  return contractOf({
    runId,
    sessionId,
    project,
    goal,
    mode,
    checks: forGoal(
      await checksIn(
        { appHome: around.appHome, home: around.home, root: project.ref.root },
        { last, mode, isWide },
      ),
      mode,
      goal,
    ),
    ...chosen,
    caps,
    scope,
    hasServers,
    kinds,
  });
}

/** The checks of the task before, or those of another mode. The person can have said no to the tests of the folder since. */
async function checksIn(
  {
    appHome,
    home,
    root,
  }: { readonly appHome: string; readonly home: string; readonly root: string },
  { last, mode, isWide }: Pick<Waiting, "last" | "mode" | "isWide">,
): Promise<Contract["acceptance_checks"]> {
  if (mode !== last.mode) return checksFor(mode, [], await testsFor(appHome, home, root), isWide);
  if (!(await isOff(appHome, home))) return last.acceptance_checks;
  const left = withoutTests(last.acceptance_checks);
  return left.length > 0 ? left : checksFor(mode, [], null);
}
