/** A real kernel in a home of its own, runs whose worker is the test, and the server in front of both. */
import { mkdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KernelClient, KernelError, type MethodParams, Token } from "@harness/protocol";
import { killKernel, startKernel } from "../../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";
import { contractOf } from "../../../runtime/test/support/task.ts";
import type { Ports } from "../../src/ports.ts";
import type { WebOptions, WebServer } from "../../src/server.ts";
import type { Question, Run, RunEvent, StreamMessage } from "../../src/wire.ts";
import { closeServers, NO_PORTS, serve } from "./web.ts";

type NewEvent = Omit<MethodParams["run.append_event"], "run_id">;

export class Lab {
  readonly at: KernelHome;
  #kernel: KernelHome["kernel"];
  readonly #workers: KernelClient[] = [];

  private constructor(at: KernelHome) {
    this.at = at;
    this.#kernel = at.kernel;
  }

  static async open(): Promise<Lab> {
    return new Lab(await kernelHome());
  }
  /** Runs beside those that somebody else has in this home. That one closes it. */
  static in(at: KernelHome): Lab {
    return new Lab(at);
  }

  get ports(): Ports {
    const openKernel = () => KernelClient.connect({ appHome: this.at.home, as: "owner" });
    const branch = async ({ session_id }: Run) =>
      (await this.at.system.call("ledger.session_get", { session_id })).git_branch ?? null;
    // The system connection of the same user, as the runtime has it. The sessions of the page go through it.
    const openSystem = () => KernelClient.connect({ appHome: this.at.home, as: "system" });
    return { ...NO_PORTS, openKernel, branch, openSystem };
  }

  /** The first call of this method gets no answer, and nobody knows whether the kernel has it. `arrives`: it has. */
  losing(method: keyof MethodParams, arrives: boolean): Ports {
    let isLost = true;
    const openKernel = async () => {
      const client = await this.ports.openKernel();
      const call = client.call.bind(client);
      client.call = (async (...given: Parameters<typeof call>) => {
        if (!isLost || given[0] !== method) return call(...given);
        isLost = false;
        if (arrives) await call(...given);
        throw gone();
      }) as typeof client.call;
      return client;
    };
    return { ...this.ports, openKernel };
  }

  serve(given: Partial<WebOptions> = {}): Promise<WebServer> {
    return serve({ ports: this.ports, follow: { pauseMs: () => 50 }, ...given });
  }

  /** A run, and the worker that writes its events. */
  /** A run in a new session, or in `sessionId` when it is given: then several runs are open in one session. */
  async run(runId: string, projectId = "demo", sessionId?: string): Promise<Worker> {
    const folder = join(this.at.home, "..", projectId);
    mkdirSync(folder, { recursive: true });
    const session_id =
      sessionId ??
      (
        await this.at.system.call("ledger.session_create", {
          surface: "studio",
          mode: "ask",
          model_profile: "replay",
          project_id: projectId,
          git_branch: "δοκιμή",
        })
      ).session_id;
    const contract = contractOf({
      run_id: runId,
      session_id,
      project: { project_id: projectId, root: realpathSync(folder), display_name: projectId },
      mode: "ask",
      tool_classes: ["read", "shell"],
    });
    const grant = await this.at.system.call("run.submit", { contract });
    const client = await KernelClient.connectWith({
      socketPath: join(this.at.home, "run", "kernel.sock"),
      token: new Token(grant.run_token),
    });
    this.#workers.push(client);
    return new Worker(this.at.system, client, grant.run);
  }

  /** The question that a run asks before a command. */
  async question(runId: string, shell: string): Promise<Question> {
    const { lease_epoch } = await this.at.system.call("run.get", { run_id: runId });
    const { approval, short_code } = await this.at.system.call("trust.approval_create", {
      run_id: runId,
      lease_epoch,
      request: { permission: "process_exec", tool_class: "shell", command: { shell } },
    });
    return { ...approval, short_code };
  }

  /** Changes the record behind the back of the kernel, as time or a broken disk would. */
  ledger(sql: string, ...values: (string | number)[]): void {
    const ledger = new DatabaseSync(join(this.at.home, "state", "ledger.sqlite"), {
      timeout: 5_000,
    });
    try {
      ledger.prepare(sql).run(...values);
    } finally {
      ledger.close();
    }
  }

  /** How many programs are connected to the kernel, this one included. */
  async clients(): Promise<number> {
    return (await this.at.system.call("kernel.health", {})).clients;
  }

  crash(): Promise<void> {
    return killKernel(this.#kernel);
  }
  async start(): Promise<void> {
    this.#kernel = await startKernel(this.at.home);
  }

  async close(): Promise<void> {
    await closeServers();
    for (const worker of this.#workers) worker.close();
    this.at.system.close();
    this.at.owner.close();
    await killKernel(this.#kernel);
    // Only this home. Another kernel of the same test file may still work in its own.
    await rm(dirname(this.at.home), { recursive: true, force: true });
  }
}

export class Worker {
  readonly #system: KernelClient;
  readonly #client: KernelClient;
  readonly #run: Pick<Run, "run_id" | "lease_epoch">;

  constructor(system: KernelClient, client: KernelClient, run: Run) {
    this.#system = system;
    this.#client = client;
    this.#run = { run_id: run.run_id, lease_epoch: run.lease_epoch };
  }

  async event(event: NewEvent): Promise<number> {
    const { run_id } = this.#run;
    return (await this.#client.call("run.append_event", { run_id, ...event })).run_seq;
  }

  /** Says that a prepared effect is on its way into the world. */
  async dispatch(effect_id: string): Promise<void> {
    await this.#client.call("run.dispatch_effect", { run_id: this.#run.run_id, effect_id });
  }

  /** So many pieces of text of the model, one event each. */
  async says(...pieces: readonly string[]): Promise<void> {
    for (const text of pieces)
      await this.#system.call("ledger.append_stream_event", { ...this.#run, text });
  }

  /** Gives its connection back. The kernel has only so many, and the run stays open. */
  leaves(): void {
    this.#client.close();
  }

  async ends(): Promise<void> {
    const { run_id } = this.#run;
    await this.#system.call("run.cancel", { run_id, reason: "the test is over" });
  }
}

/** The kernel was asked, and no answer came. */
export const gone = () =>
  new KernelError({ code: "ERR_CONNECTION_LOST", message: "gone", outcome: "unknown_outcome" });

export const count = (length: number, word = "λέξη"): string[] =>
  Array.from({ length }, (_, at) => `${word} ${at + 1} `);

/** Reads on until a message fits, and gives everything that came. */
export async function until(
  messages: AsyncIterator<StreamMessage, void>,
  isLast: (message: StreamMessage) => boolean,
): Promise<StreamMessage[]> {
  const seen: StreamMessage[] = [];
  for (;;) {
    const step = await messages.next();
    if (step.done === true) return seen;
    seen.push(step.value);
    if (isLast(step.value)) return seen;
  }
}

export const eventsIn = (messages: readonly StreamMessage[]): RunEvent[] =>
  messages.flatMap((message) => (message.type === "event" ? [message.event] : []));
export const seqsIn = (messages: readonly StreamMessage[]): number[] =>
  eventsIn(messages).map(({ run_seq }) => run_seq);
export const from = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, at) => first + at);
export const isType =
  (type: StreamMessage["type"]) =>
  (message: StreamMessage): boolean =>
    message.type === type;
export const isEvent =
  (seq: number) =>
  (message: StreamMessage): boolean =>
    message.type === "event" && message.event.run_seq === seq;
