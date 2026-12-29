/**
 * `/helpers`: the agents that work for the task on the screen, what each of them does now, and the lines of one of them while the task goes on
 * (plan §7.2, §8.3, §14). All of it is read from the record of the kernel, as the page of a run reads it. No agent gets a word from here.
 */
import { questionIn } from "@harness/orchestrator";
import type { ContractTypes, KernelClient, RunSummary } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { type Language, languageOf } from "../history/language.ts";
import type { KernelDoor } from "../kernel.ts";
import { agentsOf, eventsOf, shortId } from "../runs.ts";
import { duration } from "../show/look.ts";
import type { Desk } from "./desk.ts";
import { View } from "./view.ts";

type Run = ContractTypes["Run"];

/** So many of the last steps of an agent say what it does now. */
const LAST_STEPS = 60;
const MOST_LETTERS = 200;
const BACK = "off";

const WORDS = {
  en: {
    here: "you look at the task itself already",
    noTask: "no task is on the screen, so nobody helps with it",
    nobody: "no other agent has worked for this task",
    unknown: (word: string, count: number) =>
      `there is no helper "${word}". /helpers lists ${count === 1 ? "the only one" : `all ${count}`}`,
    several: (word: string, count: number) =>
      `"${word}" is the beginning of ${count} helpers. Type more of it, or the number in the list`,
    title: "helpers",
    name: (at: number) => `helper ${at}`,
    works: (time: string, now: string) => `works for ${time}: ${now}`,
    ended: (how: string, time: string) => `${how} after ${time}`,
    done: "done",
    gone: "its program is gone",
    finishes: "finishes its record",
    foot: `/helpers 1 shows the lines of the first one while the task goes on. Esc or /helpers ${BACK} leads back.`,
  },
  el: {
    here: "κοιτάς ήδη την ίδια την εργασία",
    noTask: "καμία εργασία δεν είναι στην οθόνη, άρα κανείς δεν τη βοηθά",
    nobody: "κανένας άλλος πράκτορας δεν δούλεψε για αυτή την εργασία",
    unknown: (word: string, count: number) =>
      `δεν υπάρχει βοηθός «${word}». Το /helpers δείχνει ${count === 1 ? "τον μοναδικό" : `και τους ${count}`}`,
    several: (word: string, count: number) =>
      `με «${word}» αρχίζουν ${count} βοηθοί. Γράψε περισσότερα, ή τον αριθμό της λίστας`,
    title: "βοηθοί",
    name: (at: number) => `βοηθός ${at}`,
    works: (time: string, now: string) => `δουλεύει ${time}: ${now}`,
    ended: (how: string, time: string) => `${how} μετά από ${time}`,
    done: "τελείωσε",
    gone: "το πρόγραμμά του χάθηκε",
    finishes: "κλείνει το αρχείο του",
    foot: `Το /helpers 1 δείχνει τις γραμμές του πρώτου όσο η εργασία συνεχίζει. Με Esc ή /helpers ${BACK} γυρίζεις πίσω.`,
  },
} as const;
type Said = (typeof WORDS)[Language];

export async function helpers(desk: Desk, [word]: readonly string[]): Promise<void> {
  const said = WORDS[languageOf(desk.env)];
  if (word === BACK) {
    if (!desk.leadBack()) desk.say(said.here);
    return;
  }
  const { runId } = desk.view;
  if (runId === null) throw new UsageError(said.noTask);
  const system = await desk.kernel.system();
  const all = await agentsOf(system, runId);
  if (all.length === 0) return desk.view.note(said.nobody);
  if (word === undefined) {
    desk.view.page(said.title, await listed(system, all, Date.now(), said));
    return;
  }
  const { name, run } = chosen(all, word, said);
  await desk.lookInto(name, run);
}

/** By its number in the list, which stays the same while others come, or by the beginning of its ID. */
export function chosen(
  all: readonly RunSummary[],
  word: string,
  said: Said = WORDS.en,
): { readonly name: string; readonly run: RunSummary } {
  const isNumber = /^\d{1,3}$/.test(word);
  const like = isNumber
    ? []
    : all.filter((run) => shortId(run).startsWith(word) || run.run_id === word);
  if (like.length > 1) throw new UsageError(said.several(oneLine(visible(word), 40), like.length));
  const at = isNumber ? Number(word) - 1 : all.findIndex((run) => run === like[0]);
  const run = all[at];
  if (run === undefined) throw new UsageError(said.unknown(oneLine(visible(word), 40), all.length));
  return { name: said.name(at + 1), run };
}

async function listed(
  system: KernelClient,
  all: readonly RunSummary[],
  now: number,
  said: Said,
): Promise<string> {
  const rows = await Promise.all(
    all.map(async (run, at) => {
      const known = await system.call("run.get", { run_id: run.run_id });
      const what = oneLine(visible(wordsFor(known.contract.goal)), MOST_LETTERS);
      const state = await stateOf(system, known, run.is_lost, now, said);
      return `${at + 1}. ${state}\n   ${what}\n   ${shortId(run)}`;
    }),
  );
  return [...rows, said.foot].join("\n");
}

/** What was asked of it. The rest of what a helper hears is the same for each. */
const wordsFor = (goal: string): string => questionIn(goal) ?? goal;

async function stateOf(
  system: KernelClient,
  run: Run,
  isLost: boolean,
  now: number,
  said: Said,
): Promise<string> {
  const { run_id, state, receipt, created_at, last_seq } = run;
  const worked = (end: number) => duration(Math.max(0, end - Date.parse(created_at)));
  if (receipt !== undefined) {
    const why =
      receipt.state_reason === undefined ? "" : `: ${receipt.state_reason.replaceAll("_", " ")}`;
    const how = state === "succeeded" ? said.done : state.replaceAll("_", " ");
    return said.ended(how, worked(Date.parse(receipt.finished_utc))) + why;
  }
  if (isLost) return said.gone;
  const view = new View();
  view.begins({ runId: run_id, goal: null, contextWindow: null });
  for await (const event of eventsOf(system, run_id, last_seq, last_seq - LAST_STEPS))
    view.show(event);
  return said.works(worked(now), oneLine(view.activity || said.finishes, MOST_LETTERS));
}

/** The lines of one agent in the place of those of the task, which goes on. */
export class Inside {
  readonly #view: View;
  readonly #kernel: KernelDoor;
  readonly #tell: (error: unknown) => void;
  #stop: AbortController | null = null;

  constructor(view: View, kernel: KernelDoor, tell: (error: unknown) => void) {
    this.#view = view;
    this.#kernel = kernel;
    this.#tell = tell;
  }

  async open(name: string, run: RunSummary): Promise<void> {
    this.close();
    const system = await this.#kernel.system();
    const { contract } = await system.call("run.get", { run_id: run.run_id });
    const view = new View(undefined, this.#view.language);
    view.details = this.#view.details;
    view.onChange = () => this.#view.onChange();
    view.begins({
      ...{ runId: run.run_id, goal: wordsFor(contract.goal), contextWindow: null },
      startedAt: Date.parse(run.created_at),
    });
    const stop = new AbortController();
    this.#stop = stop;
    this.#view.looksInto({ name, view });
    void this.#follow(system, view, stop.signal).catch((error: unknown) => {
      if (this.#stop !== stop) return;
      this.close();
      this.#tell(error);
    });
  }

  /** False when nobody looks into one. */
  close(): boolean {
    if (this.#stop === null) return false;
    this.#stop.abort();
    this.#stop = null;
    this.#view.looksInto(null);
    return true;
  }

  async #follow(system: KernelClient, view: View, signal: AbortSignal): Promise<void> {
    const run_id = view.runId ?? "";
    for await (const event of system.follow(run_id, 0, { signal })) view.show(event);
    if (signal.aborted) return;
    view.ends((await system.call("run.receipt", { run_id })).receipt);
  }
}
