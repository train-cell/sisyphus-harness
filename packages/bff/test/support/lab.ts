/** A real kernel in a home of its own, runs whose worker is the test, and the server in front of both. */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KernelClient, KernelError, type MethodParams, Token } from "@harness/protocol";
import { networkAsked, togetherIn } from "@harness/tools";
import { Before } from "../../../cli/src/tui/changes.ts";
import { killKernel, startKernel } from "../../../protocol/test/client/support/real-kernel.ts";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import { type KernelHome, kernelHome } from "../../../runtime/test/support/kernel-run.ts";
import type { Ports } from "../../src/ports.ts";
import type { WebOptions, WebServer } from "../../src/server.ts";
import type { Question, Run, RunEvent, StreamMessage } from "../../src/wire.ts";
import { closeServers, NO_PORTS, serve } from "./web.ts";

type Mode = Parameters<NonNullable<Ports["begin"]>>[0]["mode"];
type NewEvent = Omit<MethodParams["run.append_event"], "run_id">;

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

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

  // stands in: the command line around the server (`packages/cli/src/commands/web.ts`). Its ways to the kernel are these too.
  get ports(): Ports {
    const openKernel = () => KernelClient.connect({ appHome: this.at.home, as: "owner" });
    const branch = async ({ session_id }: Run) =>
      (await this.at.system.call("ledger.session_get", { session_id })).git_branch ?? null;
    // stands in: the system connection that the command line gives the server, opened the way the runtime opens it.
    const openSystem = () => KernelClient.connect({ appHome: this.at.home, as: "system" });
    // The connection of a paired device: the kernel knows it by the token that the kernel gave the device once.
    const openDevice = (token: string) =>
      KernelClient.connectWith({
        socketPath: join(this.at.home, "run", "kernel.sock"),
        token: new Token(token),
      });
    return { ...NO_PORTS, openKernel, branch, openSystem, openDevice };
  }

  /** stands in: the command line, which begins a run for the page. The kernel takes it as a real one. */
  readonly begin: NonNullable<Ports["begin"]> = async ({ goal, mode }) => {
    const { contract } = await this.#sessionFor(`run-${randomUUID()}`, "demo", mode);
    const { run } = await this.at.system.call("run.submit", { contract: { ...contract, goal } });
    return { run_id: run.run_id, session_id: run.session_id };
  };

  /** watches: nothing. It is the look of the command line at the files of the project of a run. */
  readonly changes: Ports["changes"] = ({ contract }, written, signal) =>
    Before.clean(contract.project.root, contract.base_revision, signal).changes(written);

  /**
   * The first call of this method gets no answer, and nobody knows whether the kernel has it. `arrives`: it has.
   * stands in: a kernel that dies in this very moment. The kernel itself is the real one, before and after.
   */
  losing(method: keyof MethodParams, arrives: boolean): Ports {
    let isLost = true;
    const openKernel = async () => {
      const client = await this.ports.openKernel();
      const call = client.call.bind(client);
      // stands in: the one answer that is lost. Every other call goes to the real kernel.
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

  async #sessionFor(runId: string, projectId: string, mode: Mode, sessionId?: string) {
    const folder = join(this.at.home, "..", projectId);
    mkdirSync(folder, { recursive: true });
    // A run in `sessionId` when it is given: then several runs are open in one session.
    const session_id =
      sessionId ??
      (
        await this.at.system.call("ledger.session_create", {
          ...{ surface: "studio", mode, model_profile: "replay", project_id: projectId },
          git_branch: "δοκιμή",
        })
      ).session_id;
    const root = realpathSync(folder);
    const git = (...words: string[]) => execFileSync("git", ["-C", root, ...words]);
    if (!existsSync(join(root, ".git"))) {
      git("init", "--quiet", "-b", "main");
      const person = ["-c", "user.name=t", "-c", "user.email=t"];
      git(...person, "commit", "--quiet", "--allow-empty", "-m", "first");
    }
    const contract = contractOf({
      ...{ run_id: runId, session_id, mode, tool_classes: ["read", "edit", "shell"] },
      project: { project_id: projectId, root, display_name: projectId },
      base_revision: git("rev-parse", "HEAD").toString().trim(),
    });
    return { contract, root };
  }

  /** The folder of the project of the runs. */
  get root(): string {
    return realpathSync(join(this.at.home, "..", "demo"));
  }

  /** A run, and the worker that writes its events. */
  async run(runId: string, projectId = "demo", sessionId?: string): Promise<Worker> {
    const { contract } = await this.#sessionFor(runId, projectId, "ask", sessionId);
    const grant = await this.at.system.call("run.submit", { contract });
    const client = await KernelClient.connectWith({
      socketPath: join(this.at.home, "run", "kernel.sock"),
      token: new Token(grant.run_token),
    });
    this.#workers.push(client);
    return new Worker(this.at.system, client, grant.run);
  }

  /** A worker for a run that was resumed: the kernel gives its token to the resume, and the lab takes it as a worker would. */
  async resume(runId: string, command_id = `resume-${runId}`): Promise<Worker> {
    const resumed = await this.at.system.call("run.resume", { run_id: runId, command_id });
    const client = await KernelClient.connectWith({
      socketPath: join(this.at.home, "run", "kernel.sock"),
      token: new Token(resumed.run_token),
    });
    this.#workers.push(client);
    return new Worker(this.at.system, client, resumed.run);
  }

  /** The question that a run asks before a command. */
  async question(runId: string, shell: string): Promise<Question> {
    const { lease_epoch } = await this.at.system.call("run.get", { run_id: runId });
    const { approval, short_code } = await this.at.system.call("trust.approval_create", {
      run_id: runId,
      lease_epoch,
      request: { permission: "process_exec", tool_class: "shell", command: { shell } },
    });
    const network = networkAsked(approval.payload);
    return {
      ...{ ...approval, short_code, change_id: null, together: togetherIn(approval) },
      ...(network === null ? {} : { network }),
    };
  }

  /** The question that a run asks before it writes files: each path in the project with its new text. */
  async fileQuestion(runId: string, files: Readonly<Record<string, string>>): Promise<Question> {
    const { lease_epoch } = await this.at.system.call("run.get", { run_id: runId });
    const names = Object.keys(files);
    const change = names.map((name) => {
      const path = join(this.root, name);
      const before = existsSync(path) ? readFileSync(path) : null;
      const text = files[name] ?? "";
      return {
        before_sha256: before === null ? null : sha256(before),
        after_sha256: sha256(Buffer.from(text)),
        edit: { at: 0, gone: before?.length ?? 0, text },
      };
    });
    const { approval, short_code } = await this.at.system.call("trust.approval_create", {
      ...{ run_id: runId, lease_epoch },
      request: {
        ...{ permission: "fs_write", tool_class: "edit" },
        paths: names.map((name) => join(this.root, name)),
      },
      change: { tool: "write", files: change },
    });
    const shown = { short_code, change_id: null, files: names, together: togetherIn(approval) };
    return { ...approval, ...shown };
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

  /** Says that the effect has happened. */
  async settle(effect_id: string): Promise<void> {
    const outcome = "confirmed" as const;
    await this.#client.call("run.settle_effect", { run_id: this.#run.run_id, effect_id, outcome });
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
