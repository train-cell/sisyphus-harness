/**
 * A kernel only for the measurement: its home, its secrets and everything it writes lie in the private folder and go with it. So a
 * measurement starts real sandboxes and makes real commits, and leaves nothing in the ledger of the person.
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as pause } from "node:timers/promises";
import { type ContractTypes, KernelClient } from "@harness/protocol";
import type { HardwareProfile } from "./numbers.ts";
import type { Workshop } from "./workshop.ts";

type Contract = ContractTypes["TaskContract"];

const READY_MS = 10_000;
/** The kernel ends its commands and closes its ledger in this time. After it the kernel is killed, and its commands end by themselves. */
const STOP_MS = 600;
const COMMAND_MS = 20_000;
const PROJECT = "bench";
const RUN = "bench-run";
/** Text for a command that calculates for a while and only reads, so that the rules allow it without a person. */
const TEXT_BYTES = 16 * 1024 * 1024;

/** A connection to a kernel that is gone is tried a few times more, and Ctrl-C does not wait for that. One that comes too late is closed. */
function connectedOr(signal: AbortSignal, appHome: string): Promise<KernelClient> {
  const asked = KernelClient.connect({ appHome, as: "system" });
  return new Promise((done, fail) => {
    const stop = () => fail(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    asked
      .then((client) => (signal.aborted ? client.close() : done(client)), fail)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

class BenchFailed extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Each call to it hears the stop of the measurement. Ctrl-C in a terminal goes to this kernel too, and a call that was lost with it
 * would be sent again and again until its deadline.
 */
export class PrivateKernel {
  readonly #home: string;
  readonly #child: ChildProcess;
  readonly #clients: KernelClient[] = [];
  #lease = 0;

  private constructor(home: string, child: ChildProcess) {
    this.#home = home;
    this.#child = child;
  }

  static async start(
    workshop: Workshop,
    binary: string,
    machine: HardwareProfile["machine"],
    signal: AbortSignal,
  ): Promise<PrivateKernel> {
    const [home, project, temporary] = ["h", "p", "t"].map((name) => join(workshop.folder, name));
    if (home === undefined || project === undefined || temporary === undefined)
      throw new TypeError("three names give three folders");
    for (const folder of [home, project, temporary]) mkdirSync(folder, { mode: 0o700 });
    const passphrase = join(workshop.folder, "passphrase");
    writeFileSync(passphrase, randomBytes(32).toString("hex"), { mode: 0o600 });
    const line = "το μέτρο ενός υπολογιστή, one line of a text\n";
    writeFileSync(join(project, "text"), line.repeat(TEXT_BYTES / Buffer.byteLength(line)));
    // The end of its standard input ends it too, so it does not outlive a measurement that was killed.
    const child = workshop.start(
      binary,
      [
        ...["--app-home", home, "--stop-when-stdin-closes"],
        ...["--secret-store", "vault", "--vault-passphrase-file", passphrase],
      ],
      // A build for tests does not wait for the disk by itself, and then its commits would look too good.
      { HOME: home, TMPDIR: temporary, HARNESS_FULL_FLUSH: "1" },
      "pipe",
    );
    child.stdout?.resume();
    child.stderr?.resume();
    const kernel = new PrivateKernel(home, child);
    try {
      await kernel.#ready(signal);
      await kernel.#prepare(machine, project, signal);
    } catch (error) {
      await kernel.stop();
      throw error;
    }
    return kernel;
  }

  async #ready(signal: AbortSignal): Promise<void> {
    const until = Date.now() + READY_MS;
    for (;;) {
      signal.throwIfAborted();
      if (this.#child.exitCode !== null || this.#child.signalCode !== null)
        throw new BenchFailed("ERR_BENCH_KERNEL", "the kernel for the measurement ended");
      try {
        this.#clients.push(await connectedOr(signal, this.#home));
        return;
      } catch (error) {
        signal.throwIfAborted();
        // Its socket is not there yet. After the time the last answer is the reason.
        if (Date.now() > until) throw error;
      }
      await pause(20, undefined, { signal });
    }
  }

  /** A run whose commands are measured. And a profile without a bound, or the careful numbers would be the result. */
  async #prepare(
    machine: HardwareProfile["machine"],
    project: string,
    signal: AbortSignal,
  ): Promise<void> {
    const system = await this.#client(0);
    const { cores } = machine;
    const names = ["runs", "sandboxes", "test_jobs", "cron_jobs", "local_model_bytes"] as const;
    const profile: HardwareProfile = {
      format: "hardware_profile/1",
      machine,
      measured_utc: new Date().toISOString(),
      harness_version: "0.0.0",
      readings: [
        { reading_id: "memory_total", value: machine.memory_bytes, unit: "bytes", spread: null },
      ],
      limits: { runs: 1, sandboxes: cores, test_jobs: 1, cron_jobs: 1, local_model_bytes: null },
      reasons: names.map((limit) => ({ limit, reading_id: null, text: "Only to measure." })),
      heat_before: null,
      heat_after: null,
      power: "unknown",
    };
    await system.call("ability.record_hardware", profile, { signal });
    const session = await system.call("ledger.session_create", SESSION, { signal });
    const contract: Contract = {
      run_id: RUN,
      session_id: session.session_id,
      project: { project_id: PROJECT, root: project, display_name: "Measurement" },
      base_revision: null,
      contract_revision: 1,
      goal: "Measure this computer",
      acceptance_checks: [
        { check_id: "none", kind: "command", description: "none", target: "true", required: false },
      ],
      mode: "ask",
      editable_scope: ["."],
      tool_classes: ["read", "shell"],
      privacy: { local_only: true, allowed_providers: [] },
      caps: {},
    };
    this.#lease = (await system.call("run.submit", { contract }, { signal })).run.lease_epoch;
  }

  /** Each connection has its own thread in the kernel, so commands at the same time need one each. */
  async #client(index: number): Promise<KernelClient> {
    while (this.#clients.length <= index)
      this.#clients.push(await KernelClient.connect({ appHome: this.#home, as: "system" }));
    const client = this.#clients[index];
    if (client === undefined) throw new TypeError("the connection was just opened");
    return client;
  }

  /** How many commands this kernel lets run at the same time now. */
  async places(signal: AbortSignal): Promise<number> {
    const client = await this.#client(0);
    return (await client.call("ability.hardware", {}, { signal })).at_once.sandboxes;
  }

  /** Milliseconds of a write that waits until it is on the disk. */
  async commit(signal: AbortSignal): Promise<number> {
    const client = await this.#client(0);
    const began = performance.now();
    await client.call("ledger.session_create", SESSION, { signal });
    return performance.now() - began;
  }

  /** Milliseconds from the question to the answer, as a run waits for it: `nothing` ends at once, `reading` calculates for a while. */
  async command(kind: "nothing" | "reading", index: number, signal: AbortSignal): Promise<number> {
    const client = await this.#client(index);
    const began = performance.now();
    const { end, code } = await client.call(
      "trust.run_sandboxed",
      {
        run_id: RUN,
        lease_epoch: this.#lease,
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: kind === "nothing" ? "true" : "wc -w text" },
        },
        wall_ms: COMMAND_MS,
        command_id: randomUUID(),
      },
      { deadlineMs: COMMAND_MS, signal },
    );
    if (end !== "exited" || code !== 0)
      throw new BenchFailed("ERR_BENCH_COMMAND", `a command in the sandbox ended with ${end}`);
    return performance.now() - began;
  }

  /** Ends the kernel and with it every command in its sandboxes. */
  async stop(): Promise<void> {
    for (const client of this.#clients.splice(0)) client.close();
    const child = this.#child;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise((done) => child.once("exit", done));
    child.stdin?.end();
    child.kill("SIGTERM");
    const late = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await ended;
    clearTimeout(late);
  }
}

const SESSION = {
  surface: "tui",
  mode: "ask",
  model_profile: "none",
  project_id: PROJECT,
} as const;
