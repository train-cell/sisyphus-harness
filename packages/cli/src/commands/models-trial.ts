/** `models trial`: how often the rules on trial would have taken another model than the one that did the task (plan H8 "shadow mode"). */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { BRAND, type KernelClient, type MethodResults } from "@harness/protocol";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { count, type Look, localTime, table, wrapped } from "../show/look.ts";
import { modelIn } from "../work/route.ts";
import { RULES_FILE, readRules, TRIAL_FILE } from "../work/rules-file.ts";

type Routed = MethodResults["route.list"]["items"][number];

/** Tasks of one kind that one model did, and for which the rules on trial wanted another one. */
interface Differing {
  readonly kind: string;
  readonly did: string;
  readonly wanted: string;
  readonly tasks: number;
  /** Finished, with a check that passed. */
  readonly verified: number;
}

interface Compared {
  /** When the file was last written: what older rules on trial said is not counted. */
  readonly since: string;
  /** Tasks with more than one model that was allowed. */
  readonly tasks: number;
  readonly same: number;
  /** No word: the rules on trial let none of the allowed models do it, or nobody could read them then. */
  readonly silent: number;
  readonly differing: readonly Differing[];
}

export const modelsTrial: Command = {
  name: "models trial",
  places: [],
  options: {},
  summary: "how often the rules on trial would have taken another model",
  help: `Put a table of rules into ${TRIAL_FILE} of the app folder, and work as before. The table decides nothing and no request is made for it.
This counts the tasks since the file was last written for which more than one model was allowed: how often both tables took the same one, and
where they did not, which model did the task, which one was wanted, and how many of these tasks have a check that passed.
It does not say which table is better, because nobody did a task twice. When you want the table, give it the name ${RULES_FILE}.
What the rules on trial wanted for one task: ${BRAND.command} explain TASK`,
  async run({ output, kernel, look }) {
    const { trial, problem } = await readRules(kernel.appHome);
    if (problem !== null) output.note(problem);
    const compared =
      trial === null ? null : await compare(await kernel.system(), await writtenAt(kernel.appHome));
    output.result({ version: trial?.version ?? null, compared }, () =>
      compared === null
        ? `No rules are on trial. ${BRAND.command} models trial --help says how to begin.`
        : textOf(compared, look),
    );
    return problem === null ? EXIT.success : EXIT.invalidRequest;
  },
};

const writtenAt = async (appHome: string): Promise<string> =>
  (await stat(join(appHome, TRIAL_FILE))).mtime.toISOString();

async function compare(kernel: Pick<KernelClient, "call">, since: string): Promise<Compared> {
  const found = (await decidedSince(kernel, since)).filter(
    // The first choice of a task that had one. What came after a refusal of a provider was no choice of the rules.
    ({ decision }) => decision.step === 0 && decision.eligible.length > 1,
  );
  const differing = new Map<string, Differing>();
  let [same, silent] = [0, 0];
  for (const { decision, is_verified } of found) {
    const { shadow_choice, selected, task_class: kind } = decision;
    if (shadow_choice === undefined) silent += 1;
    else if (shadow_choice === selected) same += 1;
    else {
      const [did, wanted] = [selected, shadow_choice].map(
        (id) => modelIn({ ...decision, selected: id }) ?? id,
      ) as [string, string];
      const key = JSON.stringify([kind, did, wanted]);
      const { tasks, verified } = differing.get(key) ?? { tasks: 0, verified: 0 };
      const now = { tasks: tasks + 1, verified: verified + (is_verified ? 1 : 0) };
      differing.set(key, { kind, did, wanted, ...now });
    }
  }
  return {
    ...{ since, tasks: found.length, same, silent },
    differing: [...differing.values()].sort((one, other) => other.tasks - one.tasks),
  };
}

/** The newest come first, so the first one that is too old ends it. */
async function decidedSince(
  kernel: Pick<KernelClient, "call">,
  since: string,
): Promise<readonly Routed[]> {
  const from = Date.parse(since);
  const all: Routed[] = [];
  let cursor: string | null = null;
  do {
    const page: MethodResults["route.list"] = await kernel.call("route.list", {
      limit: 200,
      ...(cursor === null ? {} : { cursor }),
    });
    const young = page.items.filter(({ decided_utc }) => Date.parse(decided_utc) >= from);
    all.push(...young);
    cursor = young.length < page.items.length ? null : page.next_cursor;
  } while (cursor !== null);
  return all;
}

function textOf({ since, tasks, same, silent, differing }: Compared, look: Look): string {
  const head = `${TRIAL_FILE} is on trial since ${localTime(since)}. ${count(tasks, "task")} since then had more than one model to choose from.`;
  const lines = [wrapped(head, look.width)];
  if (tasks === 0) return head;
  lines.push(`${same} of them: both tables took the same model`);
  if (silent > 0) lines.push(`${silent} of them: the rules on trial named no model`);
  if (differing.length === 0) return lines.join("\n");
  const rows = differing.map((one) => [
    one.kind.replaceAll("_", " "),
    String(one.tasks),
    String(one.verified),
    `${one.did} → ${one.wanted}`,
  ]);
  return [
    ...lines,
    "",
    table([["KIND", "TASKS", "VERIFIED", "DID IT → WAS WANTED"], ...rows], look.width),
    "",
    wrapped(
      "The other model did none of these tasks, so this says where the tables differ, and not which one is better.",
      look.width,
    ),
  ].join("\n");
}
