/**
 * Egress guard: stops and records every outgoing connection of this process and its worker threads
 * (plan §0 rule 5, §13). A test or demo that tries to leave the machine gets an error. The attempt is
 * kept in memory and, for child processes and threads, in a report file. Loopback connections pass on
 * the named ports, or on all.
 *
 * Guards stack: a test may put its own one on the guard of the whole test run. What the test does not
 * read goes to the guard below, so that no attempt disappears.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { threadId } from "node:worker_threads";
import { TestkitError } from "../errors.ts";
import { isLoopback } from "./hosts.ts";
import { type EgressKind, patchNode } from "./patches.ts";

export type { EgressKind } from "./patches.ts";

export interface EgressAttempt {
  kind: EgressKind;
  host: string;
  port: number | null;
  atMs: number;
  /** The process that tried it, and the thread in it. The main thread is 0. */
  pid: number;
  thread: number;
}

/** The loopback ports that stay open. "all" is for a whole test run, where tests start own servers. */
export type LoopbackPorts = readonly number[] | "all";

export interface EgressGuardOptions {
  allowLoopbackPorts: LoopbackPorts;
  /** A file that child processes append their attempts to, one JSON line each. */
  reportFile?: string;
  /** True lets a test or a program put its own guard on top of this one. */
  allowInner?: boolean;
}

export interface EgressGuard {
  /** What was stopped in this process. Attempts of children are only in the report file. */
  readonly attempts: readonly EgressAttempt[];
  allowLoopbackPort(port: number): void;
  /** Attempts of this process and its children since the last call. */
  takeAttempts(): EgressAttempt[];
  /** Throws ERR_EGRESS_RECORDED when any attempt was stopped in this process or in a child. */
  assertZeroExternalEgress(): void;
  /** Puts Node back. Attempts that nobody read go to the guard below, or are thrown when there is none. */
  uninstall(): void;
}

interface Installed {
  allowInner: boolean;
  reportFile: string | undefined;
  /** The loopback ports that are open now. */
  ports(): LoopbackPorts;
  guard: EgressGuard;
  adopt(attempt: EgressAttempt): void;
}

// On the global object: the preload file and a test runner may load this module twice in one process.
const STACK = Symbol.for("harness.testkit.egress-guards");
const holder = globalThis as unknown as Record<symbol, Installed[] | undefined>;
holder[STACK] ??= [];
const stack: Installed[] = holder[STACK];

export function recordedError(found: readonly EgressAttempt[]): TestkitError {
  const targets = found.map((item) =>
    item.port === null ? `${item.kind} ${item.host}` : `${item.kind} ${item.host}:${item.port}`,
  );
  const shown = [...new Set(targets)].slice(0, 5).join(", ");
  return new TestkitError(
    "ERR_EGRESS_RECORDED",
    `${found.length} outgoing connection(s) were stopped (${shown})`,
  );
}

/** One report line. A line that cannot be read was cut while it was written, so it is an attempt too. */
function attemptOf(line: string): EgressAttempt {
  try {
    return JSON.parse(line) as EgressAttempt;
  } catch {
    return { kind: "net", host: "unreadable report line", port: null, atMs: 0, pid: 0, thread: 0 };
  }
}

function openReport(file: string): void {
  try {
    appendFileSync(file, "");
  } catch {
    throw new TestkitError(
      "ERR_EGRESS_REPORT",
      "the report file cannot be written, so attempts of this process would be lost",
    );
  }
}

/** The guard that is on top now, if there is one. */
export function activeEgressGuard(): EgressGuard | undefined {
  return stack.at(-1)?.guard;
}

export function installEgressGuard(options: EgressGuardOptions): EgressGuard {
  const below = stack.at(-1);
  if (below !== undefined && !below.allowInner)
    throw new TestkitError(
      "ERR_EGRESS_ALREADY_INSTALLED",
      "the egress guard is already installed here",
    );
  const { reportFile } = options;
  if (reportFile !== undefined) openReport(reportFile);
  const ports = options.allowLoopbackPorts;
  const everyPort = ports === "all";
  const allowed = new Set<number>(ports === "all" ? [] : ports);
  const own: EgressAttempt[] = [];
  let readOwn = 0;
  let readLines = 0;

  const keep = (attempt: EgressAttempt): void => {
    own.push(attempt);
    if (reportFile === undefined) return;
    try {
      appendFileSync(reportFile, `${JSON.stringify(attempt)}\n`);
    } catch {
      // The attempt is stopped and in memory. A child has nobody who reads its memory, so it says so.
      process.emitWarning("ERR_EGRESS_REPORT: a stopped connection could not be reported");
    }
  };

  /** Attempts of other processes and threads. The own ones are in memory already. */
  const reported = (): EgressAttempt[] => {
    if (reportFile === undefined || !existsSync(reportFile)) return [];
    return readFileSync(reportFile, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map(attemptOf)
      .filter((attempt) => attempt.pid !== process.pid || attempt.thread !== threadId);
  };

  const take = (): EgressAttempt[] => {
    const lines = reported();
    const fresh = [...own.slice(readOwn), ...lines.slice(readLines)];
    readOwn = own.length;
    readLines = lines.length;
    return fresh;
  };

  const restore = patchNode({
    allows: (host, port) => isLoopback(host) && (everyPort || (port !== null && allowed.has(port))),
    refuse: (kind, host, port) => {
      keep({ kind, host, port, atMs: Date.now(), pid: process.pid, thread: threadId });
      const where = port === null ? host : `${host}:${port}`;
      return new TestkitError(
        "ERR_EGRESS_BLOCKED",
        `an outgoing ${kind} connection to ${where} was stopped`,
      );
    },
    childEnv: (env) => egressChildEnv({}, env),
  });

  const guard: EgressGuard = {
    get attempts(): readonly EgressAttempt[] {
      readOwn = own.length;
      return own;
    },
    allowLoopbackPort(port: number): void {
      allowed.add(port);
    },
    takeAttempts: take,
    assertZeroExternalEgress(): void {
      take();
      const all = [...own, ...reported()];
      if (all.length > 0) throw recordedError(all);
    },
    uninstall(): void {
      const position = stack.findIndex((item) => item.guard === guard);
      if (position === -1) return;
      if (position !== stack.length - 1)
        throw new TestkitError("ERR_EGRESS_ORDER", "another guard is on top; take that away first");
      stack.pop();
      restore();
      const unread = take();
      if (unread.length === 0) return;
      const next = stack.at(-1);
      if (next === undefined) throw recordedError(unread);
      for (const attempt of unread) next.adopt(attempt);
    },
  };
  stack.push({
    allowInner: options.allowInner === true,
    reportFile,
    ports: () => (everyPort ? "all" : [...allowed]),
    guard,
    adopt: keep,
  });
  return guard;
}

/**
 * The environment that lets a child Node process load the same guard from the preload file. What the
 * options leave out comes from the guard that is on top here; the report goes to the nearest guard that
 * has a report file, because an attempt must reach somebody. `base` is the environment of the child.
 */
export function egressChildEnv(
  options: Partial<EgressGuardOptions> = {},
  base: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const reportFile =
    options.reportFile ?? stack.findLast((item) => item.reportFile !== undefined)?.reportFile;
  if (reportFile === undefined)
    throw new TestkitError(
      "ERR_EGRESS_REPORT",
      "a child process needs a report file, or nobody learns what it tried",
    );
  // --require and not --import: Node skips --import in a worker thread that runs a piece of text.
  // The quotes keep a path with spaces in one piece.
  const preload = `--require ${JSON.stringify(fileURLToPath(new URL("./preload.ts", import.meta.url)))}`;
  const existing = base.NODE_OPTIONS ?? "";
  const ports = options.allowLoopbackPorts ?? stack.at(-1)?.ports() ?? [];
  return {
    NODE_OPTIONS: existing.includes(preload) ? existing : `${existing} ${preload}`.trim(),
    HARNESS_EGRESS_ALLOW: ports === "all" ? ports : ports.join(","),
    HARNESS_EGRESS_REPORT: reportFile,
  };
}
