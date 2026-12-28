/**
 * The command of a job (`cron command`; plan §13, H9): a run that asks no model. It goes the way of a command that the person types with `!`
 * (person-command.ts), and nobody sits here: a question of the rules waits for the phone or the page of the owner.
 */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import type { Invocation } from "../command.ts";
import { commandsBefore, doCommand } from "./person-command.ts";

/** So much of what it printed goes into the history and into a message. The end counts most, and the record of its run has all of it. */
const MOST_TOLD = 1_500;

export interface CommandSaid {
  /** Its end in one line, and below it what it printed. */
  readonly answer: string;
  readonly unanswered: number;
}

export async function commandOfJob(
  { io, kernel, look }: Pick<Invocation, "io" | "kernel" | "look">,
  contract: ContractTypes["TaskContract"],
  grant: RunGrant,
  { note, patienceMs }: { readonly note: (text: string) => void; readonly patienceMs: number },
): Promise<CommandSaid> {
  const { max_wall_ms } = contract.caps;
  const { outcome, unanswered } = await doCommand(
    {
      system: await kernel.system(),
      owner: () => kernel.owner(),
      ...{ appHome: kernel.appHome, sitting: null, look, note, patienceMs },
      ...(max_wall_ms === undefined ? {} : { seconds: Math.ceil(max_wall_ms / 1_000) }),
      signal: io.interrupted,
    },
    contract,
    grant,
  );
  return { answer: toldOf(outcome.text), unanswered };
}

/** The same words from the record, for a command whose worker has said them to a scheduler that is gone. */
export async function saidByCommand(
  system: Pick<KernelClient, "call">,
  { run_id, session_id }: Pick<ContractTypes["Run"], "run_id" | "session_id">,
): Promise<string> {
  const before = (await commandsBefore(system, session_id, [{ run_id }])).get(run_id);
  if (before === undefined) return "";
  return toldOf(before.text === "" ? before.head : `${before.head}\n${before.text}`);
}

/** The first line says how it ended, and stays whole. Of a long output the last part is told. */
function toldOf(text: string): string {
  const [head = "", ...lines] = text.trimEnd().split("\n");
  const printed = lines.join("\n");
  if (printed.length <= MOST_TOLD) return printed === "" ? head : `${head}\n${printed}`;
  const last = printed.slice(-MOST_TOLD).toWellFormed();
  // A line that begins in its middle says nothing.
  const whole = last.slice(last.indexOf("\n") + 1);
  return `${head}\n[…]\n${whole}`;
}
