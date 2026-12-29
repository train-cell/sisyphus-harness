/**
 * Whoever answers when the rules do not decide by themselves (plan §6.2): the automatic review, or the person at a surface.
 * Without one, a question is a refusal.
 */
import type { FilesChange, MethodResults } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import type { ActionRequest } from "../tool.ts";

export type PermissionAnswer = MethodResults["trust.check_permission"];

export interface Question {
  readonly contract: TaskContract;
  readonly tool: string;
  readonly summary: string;
  /** Null when only a hook asks. */
  readonly request: ActionRequest | null;
  readonly reason: string;
  /** Who may answer. A review may not answer what is for a person. */
  readonly answeredBy: "review" | "person";
  readonly ring: PermissionAnswer["ring"];
  /** The kernel starts this command itself and looks at the approval while it does, so a yes has to be an approval there. */
  readonly inKernel: boolean;
  /**
   * It is about files: with a change they are written, and without one they are read. When it has a request, the kernel keeps it (D240), and a yes
   * comes with an approval there, which is used right before the tool acts. A question of a hook alone has none, and lives in this program.
   */
  readonly files?: { readonly paths: readonly string[]; readonly change?: FilesChange };
  /** How long this command may take, as the kernel hears it again at the start. Without it the kernel has its own time. */
  readonly wallMs?: number;
  /** A hook wants somebody to look at this one, whatever was answered before. */
  readonly byHook?: true;
  /** The command is a job: the kernel asks for the approval of a job, which no yes to a command gives. */
  readonly background?: boolean;
  /** The call that asks, when the model itself has made it. No other call of the run has this name. */
  readonly call?: string;
  /**
   * What later calls of the same answer would ask, as far as one yes would say the same about them (`alike.ts`). Whoever asks a person asks about all
   * of them at once, and each is still asked about at its turn, so nothing has to be done with it.
   */
  readonly alike?: (signal: AbortSignal) => Promise<readonly Question[]>;
}

export type Answer =
  | {
      readonly yes: true;
      /**
       * The approval in the kernel. A command needs one, because the kernel runs it and uses the approval once. So does
       * everything that only a person may allow. One about files is used by whoever changes them.
       */
      readonly approvalId?: string;
    }
  /**
   * `nobody`: no one who could say yes sits at the question, so the no is for want of a yes and is no decision of anybody (D47).
   */
  | { readonly yes: false; readonly reason: string; readonly nobody?: true };

export interface Approver {
  ask(question: Question, signal: AbortSignal): Promise<Answer>;
}
