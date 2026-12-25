/**
 * A whole task as the program leads it: `lead` of the command with its kernel, its agents, its tools and its checks. Only the model is
 * played. What was asked and what came of it is read from the record of the kernel.
 */
import type { ContractTypes, MethodResults } from "@harness/protocol";
import type { AcceptanceCheck, TaskContract } from "@harness/runtime";
import type { Plan } from "../../src/orchestrate.ts";
import type { Given } from "./assembly.ts";
import { type Plays, Site } from "./site.ts";

type Run = MethodResults["run.get"];
type Receipt = ContractTypes["ResultReceipt"];

export interface Told {
  readonly receipt: Receipt;
  readonly answer: string;
}

/** A file has to be there and must not say "χαλασμένο". It says so itself, because the agent reads what a check has written. */
export const isGood = (name: string): string => `! grep -H χαλασμένο ${name} && test -f ${name}`;

export const checkOf = (target: string, check_id = "tests"): AcceptanceCheck => ({
  ...{ check_id, kind: "command", description: "Τα τεστ περνούν", target, required: true },
});

export class Team {
  readonly site: Site;

  private constructor(site: Site) {
    this.site = site;
  }

  static async open(contract: Partial<TaskContract> = {}, isInFolder = false): Promise<Team> {
    return new Team(await Site.open({ contract, isLed: true, isInFolder }));
  }

  close = (): Promise<void> => this.site.close();

  /** Null: somebody goes on with the task, and the record says how. */
  async run(plan: Plan | null, plays: Plays): Promise<Told> {
    await this.site.says(plays);
    const { receipt, answer } = await this.site.leads(plan === null ? null : givenOf(plan));
    return { receipt, answer };
  }

  /** The program is killed as soon as `until` says so, and another one takes the task over. */
  async killed(plan: Plan, plays: Plays, until: () => Promise<boolean>): Promise<void> {
    await this.site.says(plays);
    await this.site.killed(null, until, givenOf(plan));
    await this.site.takeOver();
  }

  get notes(): readonly string[] {
    return this.site.notes;
  }

  /** The agents of the task as the kernel has them, the oldest first. */
  runs = (): Promise<readonly Run[]> => this.site.runs();

  async states(): Promise<readonly string[]> {
    const { cards } = await this.site.recorded();
    return cards.map(({ card, state }) => `${card.id}: ${state}`);
  }

  /** The checks of the whole task that were run, in the order of the record. */
  async checked(): Promise<readonly string[]> {
    const events = await this.site.events();
    return events.flatMap(({ payload }) => {
      const { phase, check_id, outcome } = payload as Readonly<Record<string, unknown>>;
      return phase === "check" ? [`${check_id}: ${outcome}`] : [];
    });
  }

  /** What was asked of the agents that have this in what they were told. */
  async told(words: string | RegExp): Promise<readonly string[]> {
    const goals = await this.site.goals();
    return goals.filter((goal) =>
      typeof words === "string" ? goal.includes(words) : words.test(goal),
    );
  }
}

const givenOf = (plan: Plan): Given => ({
  plan,
  choice: { way: plan.way, by: "person", why: "the test wants it" },
});
