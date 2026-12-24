/**
 * The checks of a run (plan H4 step 6): commands that the person has named, or the test command that the project itself has. They run in the
 * sandbox of the kernel, under the same rules as a command of the model.
 */
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import type { AcceptanceCheck, CheckResult, CheckRunner, TaskContract } from "@harness/runtime";
import type { Approver, CommandEnd, KernelAccess } from "@harness/tools";
import type { Triage } from "./triage.ts";

type Mode = TaskContract["mode"];

const WALL_MS = 15 * 60_000;
/** What a person or the model reads of a failure: its end, where test programs say what broke. */
const TAIL_BYTES = 1_200;

/** In this order: the first file that is there says how the project is tested. */
const KNOWN: readonly {
  readonly file: string;
  command(text: string, has: Has): Promise<string | null>;
}[] = [
  {
    file: "package.json",
    command: async (text, has) => {
      const { scripts } = (JSON.parse(text) ?? {}) as { scripts?: Record<string, unknown> };
      const script = scripts?.test;
      if (typeof script !== "string" || /no test specified/.test(script)) return null;
      if (await has("pnpm-lock.yaml")) return "pnpm test";
      if (await has("yarn.lock")) return "yarn test";
      if ((await has("bun.lock")) || (await has("bun.lockb"))) return "bun run test";
      return "npm test";
    },
  },
  { file: "Cargo.toml", command: async () => "cargo test" },
  { file: "go.mod", command: async () => "go test ./..." },
  {
    file: "pyproject.toml",
    command: async (text, has) =>
      /pytest/.test(text) || (await has("tests")) ? "python3 -m pytest -q" : null,
  },
  { file: "pytest.ini", command: async () => "python3 -m pytest -q" },
  {
    file: "Makefile",
    command: async (text) => (/^test\s*:(?!=)/m.test(text) ? "make test" : null),
  },
];

type Has = (name: string) => Promise<boolean>;

/** The first file that is there says which language the project is written in. */
const TYPES = [
  ["tsconfig.json", "typescript"],
  ["package.json", "javascript"],
  ["Cargo.toml", "rust"],
  ["go.mod", "go"],
  ["pyproject.toml", "python"],
  ["requirements.txt", "python"],
  ["setup.py", "python"],
  ["Package.swift", "swift"],
  ["pom.xml", "java"],
  ["build.gradle", "java"],
  ["build.gradle.kts", "kotlin"],
  ["Gemfile", "ruby"],
  ["composer.json", "php"],
  ["CMakeLists.txt", "cpp"],
] as const;

/** For the counts of finished tasks. `none` when no file says it. */
export async function projectTypeOf(root: string): Promise<string> {
  for (const [file, type] of TYPES) if (await isThere(join(root, file))) return type;
  return "none";
}

const isThere = (place: string): Promise<boolean> =>
  access(place).then(
    () => true,
    () => false,
  );

/** The command with which this project is tested, or null when no file says so. */
export async function testCommandOf(root: string): Promise<string | null> {
  const has: Has = (name) => isThere(join(root, name));
  for (const { file, command } of KNOWN) {
    if (!(await has(file))) continue;
    try {
      const found = await command(await readFile(join(root, file), "utf8"), has);
      if (found !== null) return found;
    } catch {
      // intentionally ignored: a file that cannot be read says nothing about tests, and the next one may
    }
  }
  return null;
}

/**
 * The checks of the contract. What the person has named must pass. The tests of the project must pass when the run is there to change
 * something. When nothing can be measured, the only judge is the person, and the receipt says so.
 */
export function checksFor(
  mode: Mode,
  named: readonly string[],
  tests: string | null,
  /** The tests of the project have to pass too when the person has named a smaller check. */
  isWide = false,
): AcceptanceCheck[] {
  const checks = named.map((command, index) => ({
    check_id: `named-${index + 1}`,
    kind: "command" as const,
    description: "The check that you have named passes",
    target: command,
    required: true,
  }));
  if (
    (named.length === 0 || isWide) &&
    tests !== null &&
    !named.includes(tests) &&
    mode !== "plan"
  ) {
    checks.push({
      check_id: "tests",
      kind: "command",
      description: "The tests of the project pass",
      target: tests,
      required: mode !== "ask",
    });
  }
  if (checks.length > 0) return checks;
  return [
    {
      check_id: "person",
      kind: "person",
      description: mode === "plan" ? "You find the plan right" : "You find the answer right",
      target: "Is this what you wanted?",
      required: false,
    },
  ];
}

export interface CommandChecksOptions {
  readonly contract: TaskContract;
  readonly kernel: KernelAccess;
  readonly approver: Approver;
  /** Whether the run has changed anything so far. */
  readonly hasChanged: () => Promise<boolean>;
  /** Finds the first failure in what a check has written, or null when that is switched off. */
  readonly triage: Pick<Triage, "of"> | null;
}

export class CommandChecks implements CheckRunner {
  readonly #options: CommandChecksOptions;

  constructor(options: CommandChecksOptions) {
    this.#options = options;
  }

  async run(check: AcceptanceCheck, signal: AbortSignal): Promise<CheckResult> {
    const { check_id, kind, target, required } = check;
    if (kind === "person") {
      return { check_id, outcome: "missing", detail: "Nobody but you can say this." };
    }
    if (kind !== "command" && kind !== "test") {
      return {
        check_id,
        outcome: "missing",
        detail: `Nothing here can decide a check of the kind ${kind}.`,
      };
    }
    if (!required && !(await this.#options.hasChanged())) {
      return { check_id, outcome: "skipped", detail: "The run has changed nothing." };
    }
    return this.#command(check_id, target, signal);
  }

  async #command(check_id: string, shell: string, signal: AbortSignal): Promise<CheckResult> {
    const { contract, kernel, approver } = this.#options;
    const request = {
      permission: "process_exec",
      tool_class: "shell",
      command: { shell },
    } as const;
    const answer = await kernel.check(request, signal);
    let approvalId: string | undefined;
    if (answer.verdict === "deny") {
      return { check_id, outcome: "missing", detail: `It may not run: ${answer.reason}` };
    }
    if (answer.verdict === "ask") {
      const question = {
        contract,
        tool: "check",
        summary: `check: ${shell}`,
        request,
        reason: answer.reason,
        answeredBy: answer.answered_by ?? "review",
        ring: answer.ring,
        inKernel: true,
        wallMs: WALL_MS,
      } as const;
      const given = await approver.ask(question, signal);
      if (!given.yes)
        return { check_id, outcome: "missing", detail: `It did not run: ${given.reason}` };
      approvalId = given.approvalId;
    }
    const end = await kernel.command(
      { request, wallMs: WALL_MS, ...(approvalId === undefined ? {} : { approvalId }) },
      signal,
    );
    const evidence = end.stdout.bytes > 0 ? end.stdout.sha256 : end.stderr.sha256;
    return {
      check_id,
      outcome: end.end === "exited" && end.code === 0 ? "passed" : "failed",
      detail: await this.#detail(end, signal),
      ...(end.stdout.bytes + end.stderr.bytes === 0 ? {} : { evidence: `evidence://${evidence}` }),
    };
  }

  async #detail(end: CommandEnd, signal: AbortSignal): Promise<string> {
    const how = end.end === "exited" ? `exit ${end.code}` : end.end.replaceAll("_", " ");
    const first = `${how} after ${(end.duration_ms / 1000).toFixed(1)} s`;
    if (end.end === "exited" && end.code === 0) return first;
    // The shell has found no program of this name.
    if (end.end === "exited" && end.code === 127)
      return `${first}: a program was not found. ${BRAND.command} doctor says which ones a command can use`;
    const found = await this.#options.triage?.of(end, signal);
    if (found !== undefined && found !== null) return `${first}: ${found}`;
    const stream = end.stderr.bytes > 0 ? end.stderr : end.stdout;
    if (stream.bytes === 0) return first;
    const from = Math.max(0, stream.bytes - TAIL_BYTES);
    const { bytes } = await this.#options.kernel.blob(stream.sha256, from, TAIL_BYTES);
    const text = bytes
      .toString("utf8")
      .replace(/^\ufffd+/, "")
      .trim();
    // The end says most, and the runtime keeps the beginning of a detail.
    return `${first}: ${[...text].slice(-440).join("")}`;
  }
}
