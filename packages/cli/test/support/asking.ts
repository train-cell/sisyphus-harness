/**
 * The questions of a run on the way that they take in the program (`src/work/assemble.ts`): the rules of the kernel, the gate of the tools,
 * the review, the person, the record of the run. Every part is the real one. A test brings the run, and the model over HTTP.
 */
import { KernelRunStore, type NewEvent, type RunGrant } from "@harness/runtime";
import { type ActionRequest, type Approver, KernelTools } from "@harness/tools";
import { askSomebody, type Decision } from "../../../tools/src/run/ask.ts";
import { readModels } from "../../src/models/settings.ts";
import { reviewedBy } from "../../src/review/desk.ts";
import { lookOf } from "../../src/show/look.ts";
import { RunApprover, type Sitting } from "../../src/work/approver.ts";
import { type FeatureFlag, storedFlags } from "../../src/work/flags.ts";
import { chooseModel, type KnownModel, meet } from "../../src/work/provider.ts";
import type { Workshop } from "./workshop.ts";

const never = new AbortController().signal;

/** Whoever answers the questions of one run. */
export interface Answerers {
  readonly approver: Approver;
  /** The way to the person. */
  readonly person: RunApprover;
}

export interface Wish {
  readonly summary: string;
  readonly request: ActionRequest;
  readonly goal?: string;
}

export class Asking {
  readonly #shop: Workshop;
  readonly #grant: RunGrant;
  readonly #kernel: KernelTools;
  readonly #store: KernelRunStore;
  readonly #rows: readonly FeatureFlag[];
  readonly #model: KnownModel;

  private constructor(
    ...[shop, grant, kernel, store, rows, model]: [
      Workshop,
      RunGrant,
      KernelTools,
      KernelRunStore,
      readonly FeatureFlag[],
      KnownModel,
    ]
  ) {
    this.#shop = shop;
    this.#grant = grant;
    this.#kernel = kernel;
    this.#store = store;
    this.#rows = rows;
    this.#model = model;
  }

  static async open(shop: Workshop, grant: RunGrant): Promise<Asking> {
    const { home: appHome, system } = shop.at;
    return new Asking(
      shop,
      grant,
      await KernelTools.connect({ appHome, run: grant.run }),
      await KernelRunStore.connect({ appHome, grant }),
      await storedFlags(system),
      await meet(chooseModel(await readModels(appHome), undefined), never),
    );
  }

  async close(): Promise<void> {
    await this.#store.close();
    await this.#kernel.close();
  }

  /** As a run has them at its beginning: nothing was asked yet. Nobody sits here, as in a run that a script starts, unless the test brings them. */
  answerers(sitting: Sitting | null = null): Answerers {
    const { system, owner, home: appHome } = this.#shop.at;
    const { run } = this.#grant;
    const tell = (event: NewEvent) => this.#store.append(event);
    const { stdin, stdout, stderr } = process;
    const io = { stdin, stdout, stderr, env: this.#shop.env, cwd: this.#shop.root };
    const look = lookOf({ ...io, interrupted: never, interrupt: () => undefined }, true);
    const person = new RunApprover({
      ...{ system, owner: async () => owner, run, look, tell },
      ...{ sitting, patienceMs: 0, note: () => undefined },
    });
    const review = { appHome, system, run, rows: this.#rows, model: this.#model, tell };
    return { approver: reviewedBy(review, person).approver, person };
  }

  check(request: ActionRequest) {
    return this.#kernel.check(request, never);
  }

  /** What the rules leave open, before these answerers. */
  async ask(
    approver: Approver,
    { summary, request, goal }: Wish,
    signal: AbortSignal = never,
  ): Promise<Decision> {
    const answer = await this.#kernel.check(request, signal);
    const { contract } = this.#grant.run;
    const judges = { contract: { ...contract, goal: goal ?? contract.goal }, approver };
    const question = { tool: "bash", summary, request, answer, hookAsk: null };
    return askSomebody(judges, question, request.command !== undefined, signal);
  }
}
