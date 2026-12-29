/**
 * What new words do to a conversation that goes on (plan §7.6 "Follow-ups keep scope", H4). Short words go on with the same project and the
 * same limits. Words that name another project and say to go there begin a new conversation in it, and words that could mean two projects are
 * asked about before anything begins. No words give a right: they can only take the right to change something away.
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";
import {
  type AskReason,
  ContextFlags,
  type FollowUp,
  followUp,
  type KnownProject,
} from "@harness/context";
import type { KernelClient } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { PersonNeeded } from "../errors.ts";
import { realAt } from "../look-at.ts";
import { whichOf } from "./choose.ts";
import type { FeatureFlag } from "./flags.ts";

export interface Followed {
  /** The folder of the other project, or null when the conversation goes on where it was. */
  readonly goesTo: string | null;
  /** The person has taken the right to change anything away. */
  readonly readOnly: boolean;
  readonly wantsChange: boolean;
  /** A person was asked and took their time, so whatever was read of the project before is old. */
  readonly wasAsked?: boolean;
}

export interface Going {
  readonly system: Pick<KernelClient, "call">;
  readonly words: string;
  /** The project of the conversation, and never the copy of it in which a run works. */
  readonly home: string;
  /** The person has said which project it is, beside the words. */
  readonly isNamed: boolean;
  readonly modelId: string;
  readonly rows: readonly FeatureFlag[];
}

/** So many projects are asked about at once, the ones of the newest conversations first. */
const MOST_KNOWN = 50;

const WHY: Readonly<Record<AskReason, string>> = {
  other_project: "These words name another project than the one of this conversation:",
  same_name: "Several projects have this name:",
  unclear: "These words do not say which project they mean:",
  no_project: "These words do not say which project they mean:",
  unknown_project: "These words name a project that has had no conversation yet. Known are:",
};

export async function follow(invocation: Invocation, going: Going): Promise<Followed> {
  const { system, words, home, isNamed, modelId, rows } = going;
  const flags = new ContextFlags(modelId, rows);
  if (!flags.isOn("follow_up_rules")) return NOTHING;
  const active = projectOf(home);
  const known = isNamed ? [] : await knownProjects(system);
  const projects = [active, ...known.filter(({ path }) => path !== home)];
  const message = await spelled(words, invocation.io.env);
  const found = followUp(flags, { message, active, projects });
  if (found.action === "ask") {
    if (isNamed) return NOTHING;
    const goesTo = await chosenOf(invocation, found, active);
    return { ...NOTHING, goesTo: goesTo === home ? null : goesTo, wasAsked: true };
  }
  const { readOnly, wantsChange } = found;
  return { goesTo: found.action === "switch" ? found.path : null, readOnly, wantsChange };
}

const NOTHING: Followed = { goesTo: null, readOnly: false, wantsChange: false };

/** The folders of the home are shown with `~/`, so a person types them like that. */
async function spelled(
  words: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const home = await realAt(env.HOME ?? homedir());
  return home === null ? words : words.replace(/(?<![\p{L}\p{N}_./~-])~(?=\/)/gu, () => home);
}

/** The open project comes first: to stay is an answer too. */
function chosenOf(
  invocation: Invocation,
  { candidates, reason }: Extract<FollowUp, { action: "ask" }>,
  active: KnownProject,
): Promise<string> {
  const paths = [active, ...candidates].map(({ path }) => path);
  return whichOf(invocation, [...new Set(paths)], {
    lead: WHY[reason],
    next: "Name its folder in your words, or say it with --project",
  });
}

/** The projects in which this person has talked with the harness, the newest first. A folder that is gone is none. */
async function knownProjects(system: Pick<KernelClient, "call">): Promise<KnownProject[]> {
  const { sessions } = await system.call("ledger.session_list", { limit: 500 });
  const places = sessions.flatMap(({ surface, repo_root }) =>
    repo_root === null || surface === "eval" || surface === "cron" ? [] : [repo_root],
  );
  const known: KnownProject[] = [];
  for (const place of new Set(places)) {
    if (known.length === MOST_KNOWN) break;
    // intentionally ignored: whatever the reason is, nobody can go to a folder that cannot be looked at
    const found = await stat(place).catch(() => null);
    if (found?.isDirectory() === true) known.push(projectOf(place));
  }
  return known;
}

const projectOf = (path: string): KnownProject => ({ name: basename(path), path });

/** A conversation that only reads gets no right from words that want a change. The person gives it, or nothing begins. */
export function mustGiveRight(): never {
  throw new PersonNeeded(
    "this conversation changes nothing, and these words want a change. Say what it may do with --mode ask or --mode accept-edits",
  );
}
