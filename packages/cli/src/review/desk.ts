/** The automatic review of a run (plan §6.2), joined with the kernel, the model that is asked and the record. */
import {
  type PersonApprover,
  REVIEW_FLAG,
  type ReadFile,
  type ReviewDesk,
  ReviewingApprover,
  type ReviewNote,
  type Said,
  type Yes,
} from "@harness/orchestrator";
import type { KernelClient } from "@harness/protocol";
import type { Line, NewEvent, RunGrant } from "@harness/runtime";
import type { Approver, Question } from "@harness/tools";
import { messageOf } from "../cause.ts";
import { readModels } from "../models/settings.ts";
import { wishOf } from "../runs.ts";
import { EVERY_MODEL, type FeatureFlag } from "../work/flags.ts";
import { chooseModel, type KnownModel, meet } from "../work/provider.ts";
import { askAlone } from "./alone.ts";
import { namedFiles } from "./named-files.ts";

export interface ReviewOptions {
  readonly appHome: string;
  readonly system: Pick<KernelClient, "call">;
  readonly run: RunGrant["run"];
  readonly rows: readonly FeatureFlag[];
  /** Whoever does the work. */
  readonly model: KnownModel;
  /** `provider/model` of whoever judges it. Absent: the same model, in a conversation of its own. */
  readonly reviewer?: string;
  /** Where the runs of a task wait for a model. */
  readonly lineOf?: (model: KnownModel) => Promise<Line>;
  /** Writes an event down, for whoever follows the run or the task. */
  readonly tell: (event: NewEvent) => Promise<unknown>;
}

/** One switch for every model: a person allows it, and the kernel asks for the same one. */
export const reviewIsOn = (rows: readonly FeatureFlag[]): boolean =>
  rows.some(
    ({ flag_id, model_id, value }) =>
      flag_id === REVIEW_FLAG.flag_id && model_id === EVERY_MODEL && value.value === true,
  );

export interface Reviewed {
  readonly approver: Approver;
  /** So many questions the review has answered with a no. No person has heard them. */
  readonly denied: () => number;
}

/** Whoever answers the questions of a run. While the switch is off it is the person alone. */
export function reviewedBy(options: ReviewOptions, person: PersonApprover): Reviewed {
  if (!reviewIsOn(options.rows)) return { approver: person, denied: () => 0 };
  const approver = new ReviewingApprover(person, new KernelReviewDesk(options));
  return { approver, denied: () => approver.denied };
}

export class KernelReviewDesk implements ReviewDesk {
  readonly #options: ReviewOptions;
  #reviewer: Promise<KnownModel> | null = null;
  #wish: string | null = null;

  constructor(options: ReviewOptions) {
    this.#options = options;
  }

  async wish({ contract }: Question): Promise<string> {
    const { system, run } = this.#options;
    if (run.parent_run_id === undefined) return contract.goal;
    this.#wish ??= await wishOf(system, run.run_id);
    return this.#wish;
  }

  files(question: Question): Promise<readonly ReadFile[] | string> {
    return namedFiles(this.#options, question);
  }

  async answer(prompt: string, text: string, signal: AbortSignal): Promise<Said> {
    const { appHome, system, run, lineOf } = this.#options;
    try {
      this.#reviewer ??= reviewerFor(this.#options, signal);
      const model = await this.#reviewer;
      const line = await lineOf?.(model);
      const alone = { appHome, system, above: run, model, signal };
      return await askAlone({ ...alone, ...(line === undefined ? {} : { line }) }, prompt, text);
    } catch (error) {
      // Whoever has stopped the run gets no answer. Everything else that goes wrong here is a question for the person.
      signal.throwIfAborted();
      this.#reviewer = null;
      return { problem: messageOf(error) };
    }
  }

  async allow({ question, files, model, reason }: Yes): Promise<string> {
    const { system, run } = this.#options;
    const { request, wallMs } = question;
    if (request === null) throw new TypeError("a review answers questions about a command only");
    const { run_id, lease_epoch } = run;
    const { approval_id } = await system.call("trust.review_allow", {
      ...{ run_id, lease_epoch, request, model, reason },
      ...(wallMs === undefined ? {} : { wall_ms: wallMs }),
      files: files.map(({ name, content }) => ({ name, content })),
    });
    return approval_id;
  }

  async tell({ decision, reason, model, summary }: ReviewNote): Promise<void> {
    const payload = { phase: "review", decision, reason, model, summary };
    await this.#options.tell({ type: "status", payload });
  }
}

/** The one that the owner has named, when this run may send its words there. Else the model of the run. */
async function reviewerFor(
  { appHome, run, model, reviewer }: ReviewOptions,
  signal: AbortSignal,
): Promise<KnownModel> {
  if (reviewer === undefined || reviewer === model.name) return model;
  const { local_only, allowed_providers } = run.contract.privacy;
  const named = await meet(chooseModel(await readModels(appHome), reviewer), signal);
  const isAllowed = allowed_providers.includes(named.provider.id) && (named.isLocal || !local_only);
  return isAllowed ? named : model;
}
