/**
 * Runs the cases of cases.json against the TypeScript client. The Python runner reads the same file and does the
 * same thing, so both clients must answer every case alike (plan H1; see the file's description).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { KernelClient } from "../../../src/client/client.ts";
import { KernelError } from "../../../src/client/errors.ts";
import { Token } from "../../../src/client/token.ts";
import type { FakeKernel, Script } from "./fake-kernel.ts";
import { startFakeKernel } from "./fake-kernel.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  startKernel,
  systemCall,
} from "./real-kernel.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

interface ErrorExpect {
  /** One code, or the codes that the case allows (a race between two honest ends of a call). */
  code: string | readonly string[];
  outcome: string;
  retry?: string;
  rpc_code?: number;
}
interface Expect {
  ok?: boolean;
  result?: JsonObject;
  error?: ErrorExpect;
}
interface CallSpec {
  method: string;
  params: Json;
  repeat?: number;
  deadline_ms?: number;
  resolve_large?: string;
  expect: Expect;
}
type Step =
  | { connect: { as: string; token?: string; expect?: Expect } }
  | { calls: CallSpec[]; parallel?: boolean }
  | { start_kernel: { fault?: string } }
  | { kill_kernel: true }
  | { setup_session: { session_id: string; project_id: string } }
  | { chmod: { file: string; mode: string } }
  | { home: string }
  | { expect_fake_seen: Record<string, number> }
  | { expect_fake_seen_at_least: Record<string, number> };

export interface Case {
  id: string;
  server: "real" | "fake";
  script?: Script;
  steps: Step[];
}

export interface CaseFile {
  format: number;
  cases: Case[];
  contract_template: JsonObject;
  contracts: Record<string, JsonObject>;
}

export const CASE_FILE_PATH = new URL("../cases.json", import.meta.url);

export function loadCases(): CaseFile {
  return JSON.parse(readFileSync(CASE_FILE_PATH, "utf8")) as CaseFile;
}

/** The state of one case: the home, the kernel or fake that serves it and the clients that are open. */
class Run {
  home = "";
  kernel: RunningKernel | null = null;
  fake: FakeKernel | null = null;
  clients: KernelClient[] = [];
  lastClient: KernelClient | null = null;
  readonly file: CaseFile;

  constructor(file: CaseFile) {
    this.file = file;
  }

  async close(): Promise<void> {
    for (const client of this.clients) client.close();
    if (this.fake !== null) await this.fake.close();
    if (this.kernel !== null) await killKernel(this.kernel);
  }
}

/** Runs one case. Throws an Error that says which step and which value differed. */
export async function runCase(file: CaseFile, testCase: Case): Promise<void> {
  const run = new Run(file);
  try {
    if (testCase.server === "fake") {
      run.home = await makeHome();
      await prepareTokens(run.home);
      run.fake = await startFakeKernel(run.home, testCase.script ?? "plain");
    }
    for (const [index, step] of testCase.steps.entries()) {
      await runStep(run, step).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${testCase.id}, step ${index + 1}: ${message}`);
      });
    }
  } finally {
    await run.close();
  }
}

export async function prepareTokens(home: string): Promise<void> {
  await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
  for (const name of ["owner.token", "system.token"]) {
    const token = randomBytes(32).toString("hex");
    await writeFile(join(home, "run", name), `${token}\n`, { mode: 0o600 });
  }
}

async function runStep(run: Run, step: Step): Promise<void> {
  if ("home" in step) {
    run.home = await makeHome(step.home === "long");
    await prepareTokens(run.home);
    return;
  }
  if ("start_kernel" in step) {
    if (run.home === "") run.home = await makeHome();
    await mkdir(join(run.home, "run"), { recursive: true, mode: 0o700 });
    run.kernel = await startKernel(run.home, step.start_kernel.fault);
    return;
  }
  if ("kill_kernel" in step) {
    if (run.kernel !== null) await killKernel(run.kernel);
    run.kernel = null;
    return;
  }
  if ("setup_session" in step) {
    const { session_id, project_id } = step.setup_session;
    await systemCall(run.home, "ledger.session_create", {
      session_id,
      surface: "tui",
      mode: "ask",
      model_profile: "default",
      project_id,
    });
    return;
  }
  if ("chmod" in step) {
    await chmod(join(run.home, "run", step.chmod.file), Number.parseInt(step.chmod.mode, 8));
    return;
  }
  if ("connect" in step) {
    await connectStep(run, step.connect);
    return;
  }
  if ("calls" in step) {
    await callsStep(run, step);
    return;
  }
  if ("expect_fake_seen_at_least" in step) {
    if (run.fake === null) throw new Error("expect_fake_seen_at_least needs a fake server");
    for (const [method, count] of Object.entries(step.expect_fake_seen_at_least)) {
      const seen = run.fake.seen.get(method) ?? 0;
      if (seen < count)
        throw new Error(`the fake saw ${seen} ${method} calls, expected at least ${count}`);
    }
    return;
  }
  const expected = step.expect_fake_seen;
  if (run.fake === null) throw new Error("expect_fake_seen needs a fake server");
  for (const [method, count] of Object.entries(expected)) {
    const seen = run.fake.seen.get(method) ?? 0;
    if (seen !== count) throw new Error(`the fake saw ${seen} ${method} calls, expected ${count}`);
  }
}

async function connectStep(
  run: Run,
  spec: { as: string; token?: string; expect?: Expect },
): Promise<void> {
  const principal = spec.as as "owner" | "system" | "anonymous";
  const attempt =
    spec.token === undefined
      ? KernelClient.connect({ appHome: run.home, as: principal })
      : KernelClient.connectWith({
          socketPath: join(run.home, "run", "kernel.sock"),
          token: new Token(spec.token === "wrong" ? "0".repeat(64) : spec.token),
        });
  if (spec.expect?.error !== undefined) {
    const error = await attempt.then(
      (client) => {
        client.close();
        throw new Error("the connection was accepted, but an error was expected");
      },
      (caught: unknown) => caught,
    );
    await checkError(run, error, spec.expect.error);
    return;
  }
  const client = await attempt;
  run.clients.push(client);
  run.lastClient = client;
}

async function callsStep(run: Run, step: { calls: CallSpec[]; parallel?: boolean }): Promise<void> {
  const client = run.lastClient;
  if (client === null) throw new Error("a call needs a connection first");
  const copies: Array<{ spec: CallSpec; index: number }> = [];
  for (const spec of step.calls) {
    for (let index = 0; index < (spec.repeat ?? 1); index += 1) copies.push({ spec, index });
  }
  const send = async ({ spec }: { spec: CallSpec }): Promise<unknown> => {
    const params = expandParams(run.file, spec.params);
    const options = {
      ...(spec.deadline_ms === undefined ? {} : { deadlineMs: spec.deadline_ms }),
      ...(spec.resolve_large === undefined
        ? {}
        : { resolveLargeAnswer: { projectId: spec.resolve_large } }),
    };
    return client.call(spec.method as never, params as never, options);
  };
  if (step.parallel === true) {
    const settled = await Promise.allSettled(copies.map(send));
    for (const [position, outcome] of settled.entries()) {
      const copy = copies[position];
      if (copy === undefined) continue;
      await checkOutcome(run, outcome, copy.spec.expect);
    }
    return;
  }
  for (const copy of copies) {
    const outcome = await send(copy).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    await checkOutcome(run, outcome, copy.spec.expect);
  }
}

type Settled = { status: "fulfilled"; value: unknown } | { status: "rejected"; reason: unknown };

async function checkOutcome(
  run: Run,
  outcome: Settled | PromiseSettledResult<unknown>,
  expect: Expect,
): Promise<void> {
  if (expect.error !== undefined) {
    if (outcome.status !== "rejected")
      throw new Error(`expected ${expect.error.code}, got a value`);
    await checkError(run, outcome.reason, expect.error);
    return;
  }
  if (outcome.status === "rejected") {
    await checkError(run, outcome.reason, { code: "(none)", outcome: "(none)" });
    return;
  }
  if (expect.result !== undefined && !contains(outcome.value, expect.result)) {
    throw new Error(
      `the answer ${JSON.stringify(outcome.value)} does not contain ${JSON.stringify(expect.result)}`,
    );
  }
}

async function checkError(run: Run, error: unknown, expect: ErrorExpect): Promise<void> {
  if (!(error instanceof KernelError)) {
    throw new Error(`expected a KernelError with ${expect.code}, got ${String(error)}`);
  }
  const codes = typeof expect.code === "string" ? [expect.code] : expect.code;
  if (!codes.includes(error.code))
    throw new Error(`code ${error.code}, expected ${codes.join(" or ")}`);
  if (error.outcome !== expect.outcome)
    throw new Error(`outcome ${error.outcome}, expected ${expect.outcome}`);
  if (expect.retry !== undefined && error.retry !== expect.retry) {
    throw new Error(`retry ${error.retry}, expected ${expect.retry}`);
  }
  if (expect.rpc_code !== undefined && error.rpcCode !== expect.rpc_code) {
    throw new Error(`rpc code ${String(error.rpcCode)}, expected ${expect.rpc_code}`);
  }
  await checkNoToken(run, error);
}

/** A token must not show in any text of an error: its message, its JSON, its inspect output or its stack. */
async function checkNoToken(run: Run, error: KernelError): Promise<void> {
  const secrets: string[] = [];
  for (const name of ["owner.token", "system.token"]) {
    try {
      secrets.push((await readFile(join(run.home, "run", name), "utf8")).trim());
    } catch (error: unknown) {
      // A home without a token file has no secret to leak; any other read error is a real problem.
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (!missing) throw error;
    }
  }
  const texts = [String(error), JSON.stringify(error), error.stack ?? "", error.message];
  for (const secret of secrets) {
    if (secret.length > 0 && texts.some((text) => text.includes(secret))) {
      throw new Error("a token appears in the text of an error");
    }
  }
}

/** Expands the macros of the case file: "@repeat:x:n" and "@contract:name" (see cases.json). */
export function expandParams(file: CaseFile, value: Json): Json {
  if (typeof value === "string") {
    const repeat = /^@repeat:(.):(\d+)$/.exec(value);
    if (repeat !== null) return (repeat[1] ?? "").repeat(Number(repeat[2]));
    const contract = /^@contract:(.+)$/.exec(value);
    if (contract !== null) return contractFor(file, contract[1] ?? "");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => expandParams(file, item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, expandParams(file, item)]),
    );
  }
  return value;
}

function contractFor(file: CaseFile, name: string): JsonObject {
  const override = file.contracts[name];
  if (override === undefined) throw new Error(`no contract named ${name} in cases.json`);
  return { ...file.contract_template, ...override } as JsonObject;
}

/** True when `expected` is contained in `actual`: every key of `expected` has the same value in `actual`. */
export function contains(actual: unknown, expected: unknown): boolean {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([key, value]) =>
      contains((actual as Record<string, unknown>)[key], value),
    );
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
}
