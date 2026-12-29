/** What the scheduler is given, and what it says about its work. */
import type { ContractTypes } from "@harness/protocol";
import type { Clock } from "./clock.ts";
import type { RoomOfModel, Tools } from "./execution.ts";
import type { UnreadableJob } from "./unreadable.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** What happens with the jobs, for a log or a screen. */
export type Notice =
  | { readonly kind: "started" | "taken_over"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "ended"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "skipped"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "paused"; readonly job: Job }
  /** A clock that was wrong had left the plan too far ahead. The local times are the old plan and the new one. */
  | {
      readonly kind: "planned_again";
      readonly job: Job;
      readonly from: string;
      readonly to: string;
    }
  /** The moment came, and there is no room for it: `slot`, or what the machine is short of. */
  | { readonly kind: "held"; readonly job: Job; readonly waitsFor: readonly string[] }
  /** Its stored row cannot be read. It runs nothing, and the others go on. */
  | { readonly kind: "unreadable"; readonly job: UnreadableJob }
  | { readonly kind: "problem"; readonly job: Job | null; readonly code: string };

export interface SchedulerOptions extends Omit<Tools, "clock"> {
  readonly clock: Clock;
  /** Why work that nobody waits for has to wait now. Empty: there is room. */
  readonly room: () => Promise<readonly string[]>;
  /** Why a job that works with this model has to wait now, besides that. */
  readonly roomOfModel?: RoomOfModel;
  /** So many jobs run at the same time. */
  readonly atOnce?: number;
  /** So many missed moments of a job with the policy `run_all` run after each other. */
  readonly catchUp?: number;
  /** So long a job waits for room on the machine before its moment is skipped. */
  readonly holdMs?: number;
  /** The longest pause between two looks at the clock. */
  readonly lookEveryMs?: number;
  /** Asked before each look of `start`. A program that has just woken up reaches its channels first. */
  readonly before?: () => Promise<void>;
  /** Whether somebody else tells this channel what is skipped now, so that the person does not hear it twice. */
  readonly isToldElsewhere?: (channel: string) => boolean;
  readonly onNotice?: (notice: Notice) => void;
}
