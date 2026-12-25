/**
 * The measurement that the kernel holds (plan Appendix J2, decision 0002 "What a model may do"). It draws the seed, hands out the
 * exercises, has the work judged and keeps the verdicts. This side lets the model work, and names the run.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type {
  ContractTypes,
  ExamResult,
  Exercise,
  ExerciseAgain,
  ExerciseVerdict,
  KernelClient,
} from "@harness/protocol";

type System = Pick<KernelClient, "call">;

/** A kernel sees a moment later that the program which measured before is gone. */
const FREE_AGAIN_MS = 5_000;

export class Exam {
  readonly #system: System;
  readonly #exam_id: string;

  private constructor(system: System, exam_id: string) {
    this.#system = system;
    this.#exam_id = exam_id;
  }

  /** From here on the model has no level until this measurement has its result. It ends with the connection. */
  static async begin(
    system: System,
    model: ContractTypes["AbilityModel"],
    signal: AbortSignal,
  ): Promise<Exam> {
    const until = Date.now() + FREE_AGAIN_MS;
    for (;;) {
      signal.throwIfAborted();
      try {
        const { exam_id } = await system.call("ability.begin_exam", model);
        return new Exam(system, exam_id);
      } catch (error) {
        const { code } = error as { code?: unknown };
        if (code !== "ERR_ABILITY_BUSY" || Date.now() > until) throw error;
      }
      await sleep(100, undefined, { signal });
    }
  }

  /** The exercise that comes now, or null when the kernel has all that it needs. `again`: another try that does not count. */
  async next(again?: ExerciseAgain): Promise<Exercise | null> {
    const asked = { exam_id: this.#exam_id, ...(again === undefined ? {} : { again }) };
    return (await this.#system.call("ability.next_exercise", asked)).exercise;
  }

  judge(run_id: string): Promise<ExerciseVerdict> {
    return this.#system.call("ability.judge", { exam_id: this.#exam_id, run_id });
  }

  end(speed: ContractTypes["AbilitySpeed"]): Promise<ExamResult> {
    return this.#system.call("ability.end_exam", { exam_id: this.#exam_id, speed });
  }
}
