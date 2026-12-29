/**
 * The checks of a run (plan H4 step 6): commands that the person has named, or the test command that the project itself has. They run in the
 * sandbox of the kernel, under the same rules as a command of the model.
 */
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { kindOf, ordersChange } from "@harness/router";
import type { AcceptanceCheck, CheckAnswer, CheckRunner, TaskContract } from "@harness/runtime";
import type { Approver, CommandEnd, KernelAccess } from "@harness/tools";
import { fileCheck, type GoalChecks } from "../review/goal.ts";
import type { FolderGate } from "./folder-gate.ts";
import { withoutMark } from "./reply.ts";
import type { Triage } from "./triage.ts";

type Mode = TaskContract["mode"];

/** The check that a contract has from the project itself, and not from the person. */
export const TESTS = "tests";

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

/**
 * Those that the rules of the program allow without a question, with the rule that does (`defaults/permissions/default.toml`). Nobody is asked about
 * them when they start, so the folder is asked about before (`folders.ts`). `folders.test.ts` asks the kernel whether this list still holds.
 */
export const UNASKED: Readonly<Record<string, string>> = {
  "npm test": "project-tests",
  "pnpm test": "project-tests",
  "yarn test": "project-tests",
  "cargo test": "cargo-build",
  "go test ./...": "go-tests",
};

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
export const testCommandOf = async (root: string): Promise<string | null> =>
  (await testsOf(root))?.command ?? null;

/** The same, with the file that says so. */
export async function testsOf(
  root: string,
): Promise<{ readonly command: string; readonly file: string } | null> {
  const has: Has = (name) => isThere(join(root, name));
  for (const { file, command } of KNOWN) {
    if (!(await has(file))) continue;
    try {
      const found = await command(await readFile(join(root, file), "utf8"), has);
      if (found !== null) return { command: found, file };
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
      check_id: TESTS,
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

/** The kinds of tasks that are there to change files. */
const CHANGES: ReadonlySet<ReturnType<typeof kindOf>> = new Set([
  ...(["small_edit", "bug_fix", "feature", "refactor", "bulk"] as const),
]);

/**
 * Whether the words of the person ask for a change. What says nothing about it does, and so does an order behind a question. An answer that they
 * are about says nothing of it.
 */
export const wantsChange = (goal: string): boolean => {
  const words = withoutMark(goal);
  return CHANGES.has(kindOf(words, true)) || ordersChange(words);
};

/**
 * The checks for this goal. Whoever only asks something hears no "failed" because the tests of the project were red before: they have to pass when
 * the run is there to change something, or when it has changed something all the same (D219). The checks that the person has named always count.
 */
export const forGoal = (
  checks: readonly AcceptanceCheck[],
  mode: Mode,
  goal: string,
): AcceptanceCheck[] =>
  checks.map((check) =>
    check.check_id === TESTS ? { ...check, required: mode !== "ask" && wantsChange(goal) } : check,
  );

/** Where nobody has looked at what the person has said, the tests of the folder have no yes. */
const noWord =
  ({ acceptance_checks }: Pick<TaskContract, "acceptance_checks">): FolderGate =>
  async (shell, { verdict, rule_id }) => {
    const isOfFolder = acceptance_checks.some(
      ({ check_id, kind, target }) => target === shell && (check_id === TESTS || kind === "test"),
    );
    const isSilent = verdict === "allow" && UNASKED[shell] === rule_id;
    return isOfFolder && isSilent ? "nobody has looked whether this folder may start them" : null;
  };

export interface CommandChecksOptions {
  readonly contract: TaskContract;
  readonly kernel: KernelAccess;
  readonly approver: Approver;
  /** Whether the run has changed anything so far. */
  readonly hasChanged: () => Promise<boolean>;
  /** Finds the first failure in what a check has written, or null when that is switched off. */
  readonly triage: Pick<Triage, "of"> | null;
  /** The end condition of the person, or null when there is none. */
  readonly goal: Pick<GoalChecks, "tests" | "opinion"> | null;
  /** What the person has said about the tests that the folder brings. Without it they do not run when nobody else is asked about them. */
  readonly folder?: FolderGate;
}

export class CommandChecks implements CheckRunner {
  readonly #options: CommandChecksOptions;
  /** Checks of the contract that have passed since the first one was run. */
  readonly #passed = new Set<string>();

  constructor(options: CommandChecksOptions) {
    this.#options = options;
  }

  async run(check: AcceptanceCheck, signal: AbortSignal): Promise<CheckAnswer> {
    const { check_id } = check;
    if (check_id === this.#options.contract.acceptance_checks[0]?.check_id) this.#passed.clear();
    this.#passed.delete(check_id);
    const result = await this.#decide(check, signal);
    if (result.outcome === "passed") this.#passed.add(check_id);
    return result;
  }

  async #decide(check: AcceptanceCheck, signal: AbortSignal): Promise<CheckAnswer> {
    const { contract, goal, hasChanged } = this.#options;
    const { check_id, kind, target, required } = check;
    if (kind === "person")
      return { check_id, outcome: "missing", detail: "Nobody but you can say this." };
    if (kind === "file") return fileCheck(contract.project.root, check);
    if (kind === "model") {
      if (goal === null)
        return { check_id, outcome: "missing", detail: "Nobody is here who could judge this." };
      if (!this.#isLast(check_id))
        return {
          ...{ check_id, outcome: "skipped" },
          detail: "No model is asked while a check before this one has not passed.",
        };
      return goal.opinion(check, signal);
    }
    if (!required && !(await hasChanged()))
      return { check_id, outcome: "skipped", detail: "The run has changed nothing." };
    if (kind === "command") return this.#command(check_id, target, signal);
    if (goal === null)
      return { check_id, outcome: "missing", detail: "Nobody here watches over the tests." };
    const wrong = await goal.tests(check, false);
    if (wrong !== null) return wrong;
    const result = await this.#command(check_id, target, signal);
    // What the tests start could change them too, also when they do not pass.
    return (await goal.tests(check, true)) ?? result;
  }

  /** Everything that has to pass before a model is asked has done so. Its opinions wait for no other opinion: one question asks for all. */
  #isLast(check_id: string): boolean {
    const { acceptance_checks: all } = this.#options.contract;
    const before = all.slice(
      0,
      all.findIndex((one) => one.check_id === check_id),
    );
    return before.every(
      (one) => !one.required || one.kind === "model" || this.#passed.has(one.check_id),
    );
  }

  async #command(check_id: string, shell: string, signal: AbortSignal): Promise<CheckAnswer> {
    const { contract, kernel, approver, folder = noWord(this.#options.contract) } = this.#options;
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
    const why = await folder(shell, answer, approver, signal);
    if (why !== null) return { check_id, outcome: "missing", detail: `It did not run: ${why}` };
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
      // A rule can have come while the question stood there. What it allows needs no approval, and the kernel takes none for it.
      const now = await kernel.check(request, signal);
      if (now.verdict === "deny")
        return { check_id, outcome: "missing", detail: `It may not run: ${now.reason}` };
      if (now.verdict === "ask") approvalId = given.approvalId;
    }
    const end = await kernel.command(
      { request, wallMs: WALL_MS, ...(approvalId === undefined ? {} : { approvalId }) },
      signal,
    );
    const { stdout, stderr } = end;
    const [first, second] = [stdout, stderr].filter(({ bytes }) => bytes > 0).map(handleOf);
    return {
      check_id,
      outcome: end.end === "exited" && end.code === 0 ? "passed" : "failed",
      detail: await this.#detail(end, signal),
      ...(first === undefined ? {} : { evidence: first }),
      ...(second === undefined ? {} : { errors: second }),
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

const handleOf = ({ sha256 }: CommandEnd["stdout"]): string => `evidence://${sha256}`;
