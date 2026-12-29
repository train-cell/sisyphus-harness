/**
 * watches: the real kernel, for somebody who listens at its door. Every question goes to it and every answer comes from it. A test reads what was
 * asked, and can let something happen outside right before an answer is looked for or right after it was given: that is the moment in which
 * another program changes a file or the owner a rule.
 */
import type { CommandAsk, CommandEnd, KernelAccess, KernelTools } from "../../src/kernel/access.ts";
import type { PermissionAnswer } from "../../src/run/approver.ts";
import type { FilesYes } from "../../src/run/file-asks.ts";
import type { ActionRequest } from "../../src/tool.ts";

/** `count` begins with one. */
type Moment = (request: ActionRequest, count: number) => void;

/** watches: what the real kernel is asked and what it answers. */
export class WatchedKernel implements KernelAccess {
  readonly asked: ActionRequest[] = [];
  readonly answers: PermissionAnswer[] = [];
  readonly commands: CommandAsk[] = [];
  beforeAnswer: Moment = () => undefined;
  afterAnswer: Moment = () => undefined;
  readonly #kernel: KernelTools;

  constructor(kernel: KernelTools) {
    this.#kernel = kernel;
  }

  async check(request: ActionRequest, signal: AbortSignal): Promise<PermissionAnswer> {
    const count = this.asked.push(request);
    this.beforeAnswer(request, count);
    const answer = await this.#kernel.check(request, signal);
    this.answers.push(answer);
    this.afterAnswer(request, count);
    return answer;
  }

  named(request: ActionRequest, signal: AbortSignal) {
    return this.#kernel.named(request, signal);
  }

  command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd> {
    this.commands.push(ask);
    return this.#kernel.command(ask, signal);
  }

  useFiles(yes: FilesYes) {
    return this.#kernel.useFiles(yes);
  }

  blob(sha256: string, offset: number, length: number) {
    return this.#kernel.blob(sha256, offset, length);
  }

  status() {
    return this.#kernel.status();
  }

  job(ask: CommandAsk, signal: AbortSignal) {
    this.commands.push(ask);
    return this.#kernel.job(ask, signal);
  }

  jobs() {
    return this.#kernel.jobs();
  }

  jobRead(jobId: string, offset: number, limit: number) {
    return this.#kernel.jobRead(jobId, offset, limit);
  }

  jobStop(jobId: string) {
    return this.#kernel.jobStop(jobId);
  }

  jobTold(jobId: string) {
    return this.#kernel.jobTold(jobId);
  }

  close(): void {
    this.#kernel.close();
  }
}
