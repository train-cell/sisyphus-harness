/**
 * A plugin run in the real kernel. The run belongs to one plugin: its project is the folder of the plugin, what it may change follows from
 * the rights that the plugin declares, and its rules are the exact commands that the SDK starts. Each command goes through
 * `trust.run_sandboxed`. A command that no rule allows is refused by the kernel before it starts. A right that is withdrawn ends what
 * runs, at once.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type HookEnd, HookError, KernelHookRunner, systemNode } from "@harness/hooks";
import type { KernelClient } from "@harness/protocol";
import type { RunGrant, TaskContract } from "@harness/runtime";
import { OrganError } from "./errors.ts";
import { HOST_SCRIPT } from "./host.ts";
import type { PermissionName } from "./kinds.ts";
import type { Plugin } from "./plugin.ts";
import { WHOLE_SCOPE } from "./policy.ts";

/** The program that the kit runs. Every plugin that has a program has this one. */
export const ENTRY = "entry.mjs";

/** The answer of a plugin's entry: the host prints it as the last line of its output. */
export type PluginAnswer =
  | { readonly ok: true; readonly answer: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface PluginEnd {
  readonly answer: PluginAnswer;
  /** How the program has ended, or null when its output was no text. */
  readonly end: HookEnd | null;
}

export interface RunOptions {
  readonly client: KernelClient;
  /** The home of the kernel. Its `config/rules.toml` holds the rules of the run. */
  readonly appHome: string;
  readonly plugin: Plugin;
  readonly goal: string;
}

/** The right of a plugin that is declared in its manifest. A right that is not declared is not given. */
export function hasRight(plugin: Plugin, permission: PermissionName): boolean {
  return plugin.manifest.permissions.some((grant) => grant.permission === permission);
}

/** Refuses to start a program that no scope of `process_exec` names. */
function checkMayStart(plugin: Plugin, program: string): void {
  const grants = plugin.manifest.permissions.filter((one) => one.permission === "process_exec");
  if (grants.some(({ scopes }) => scopes.includes(WHOLE_SCOPE) || scopes.includes(program))) return;
  throw new OrganError(
    "ERR_RIGHT_NOT_DECLARED",
    `the plugin does not declare process_exec for ${program}, so it is not started`,
  );
}

/** A plugin that may write in its folder runs in a run that may change the project. Any other plugin runs in a read-only one. */
export function modeOf(plugin: Plugin): "plan" | "accept_edits" {
  return hasRight(plugin, "fs_write") ? "accept_edits" : "plan";
}

/** A run that the SDK started. Each command is a word list; the kernel allows only the commands that the rules name. */
export class PluginRun {
  readonly #options: RunOptions;
  readonly #grant: RunGrant;
  readonly #runner: KernelHookRunner;
  readonly #withdrawn = new AbortController();
  readonly #going = new Set<Promise<unknown>>();

  private constructor(options: RunOptions, grant: RunGrant) {
    this.#options = options;
    this.#grant = grant;
    this.#runner = new KernelHookRunner({
      appHome: options.appHome,
      run: grant.run,
      client: options.client,
    });
  }

  /**
   * Submits the run. The rules are written first, because the kernel reads them when it starts a command. Without `commands` the run
   * may start the entry of the plugin and nothing else.
   */
  static async open(
    options: RunOptions,
    commands: readonly (readonly string[])[] = [commandWords(options.plugin)],
  ): Promise<PluginRun> {
    const mode = modeOf(options.plugin);
    // A run that only plans may start only commands that only read: the kernel refuses any other one before it starts.
    writeRules(options.appHome, commands, mode === "plan");
    const session = await options.client.call("ledger.session_create", {
      surface: "tui",
      mode,
      model_profile: "plugin-check",
      project_id: "plugin",
    });
    const contract = contractFor(options, session.session_id);
    const grant = await options.client.call("run.submit", { contract });
    return new PluginRun(options, grant);
  }

  /**
   * Runs one program of the plugin in the sandbox. The host checks the files, runs the entry with `input`, and prints its answer.
   * A command that the kernel refuses throws with the kernel's code.
   */
  async call(
    input: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
    entry: string = ENTRY,
  ): Promise<PluginEnd> {
    const { plugin } = this.#options;
    checkMayStart(plugin, entry);
    const files = plugin.files.map((file) => ({ path: file.path, sha256: file.sha256 }));
    try {
      const words = commandWords(plugin, entry);
      const end = await this.command(words, { files, input }, timeoutMs, signal);
      return { answer: answerOf(end), end };
    } catch (error) {
      if (!(error instanceof HookError)) throw error;
      if (error.code === "ERR_HOOK_INPUT")
        throw new OrganError(
          "ERR_TOO_LARGE",
          "the input and the list of the files are longer than a program can be given",
        );
      if (error.code === "ERR_HOOK_ANSWER") return { answer: NO_ANSWER, end: null };
      throw error;
    }
  }

  /** Runs any word list that the rules of this run name, with `body` as its standard input. The kernel decides and the sandbox runs. */
  async command(
    words: readonly string[],
    body: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<HookEnd> {
    const withdrawn = this.#withdrawn.signal;
    withdrawn.throwIfAborted();
    const stop = signal === undefined ? withdrawn : AbortSignal.any([signal, withdrawn]);
    const going = this.#runner.run({ words, input: JSON.stringify(body), timeoutMs }, stop);
    this.#going.add(going);
    try {
      return await going;
    } finally {
      this.#going.delete(going);
      // What a program still said after it had lost its right counts for nothing.
      withdrawn.throwIfAborted();
    }
  }

  /**
   * Takes a right away. Programs of the plugin that run now are ended, and this waits until they have. This run starts nothing more:
   * what it may do was fixed when it began, so the plugin needs a new run with the rights that are left.
   */
  async withdraw(right: PermissionName): Promise<void> {
    if (!hasRight(this.#options.plugin, right)) return;
    this.#withdrawn.abort(
      new OrganError(
        "ERR_RIGHT_WITHDRAWN",
        `the right ${right} was withdrawn, so the run has ended`,
      ),
    );
    await Promise.allSettled(this.#going);
  }

  /** The ID of the run in the kernel, for the kernel's own checks of an action. */
  get runId(): string {
    return this.#grant.run.run_id;
  }

  close(): void {
    this.#runner.close();
  }
}

const NO_ANSWER: PluginAnswer = {
  ok: false,
  code: "ERR_NO_ANSWER",
  message: "the plugin printed no answer",
};

/**
 * Reads the last line of the output as the answer of the host. The host ends with 0 after every answer, so a program that was stopped or
 * has crashed has given none, whatever it had printed before.
 */
export function answerOf(end: HookEnd): PluginAnswer {
  if (end.end === "deadline")
    return { ok: false, code: "ERR_NO_END", message: "the plugin did not end in time" };
  if (end.end !== "exited" || end.code !== 0) return NO_ANSWER;
  const line = (end.output ?? "").trimEnd().split("\n").at(-1) ?? "";
  try {
    const value = JSON.parse(line) as Partial<Record<"answer" | "code" | "message", unknown>> & {
      ok?: unknown;
    };
    if (value?.ok === true) return { ok: true, answer: value.answer ?? null };
    if (value?.ok === false && typeof value.code === "string")
      return { ok: false, code: value.code, message: String(value.message ?? "") };
  } catch {
    // intentionally ignored: the last line is not JSON, so there is no answer
  }
  return NO_ANSWER;
}

/** Node as a program of the plugin gets it: it reads the folder, writes there only with the right to, and starts nothing. */
function nodeWords(plugin: Plugin): string[] {
  const place = `${plugin.folder}/*`;
  const write = hasRight(plugin, "fs_write") ? [`--allow-fs-write=${place}`] : [];
  return [systemNode(), "--permission", `--allow-fs-read=${place}`, ...write];
}

/** The words of the host: Node with its permissions, then the entry. */
export function commandWords(plugin: Plugin, entry: string = ENTRY): string[] {
  return [...nodeWords(plugin), "--input-type=module", "-e", HOST_SCRIPT, "--", entry];
}

function contractFor(options: RunOptions, sessionId: string): TaskContract {
  return {
    run_id: `plugin-${randomUUID()}`,
    session_id: sessionId,
    project: { project_id: "plugin", root: options.plugin.folder, display_name: "plugin" },
    base_revision: null,
    contract_revision: 1,
    goal: options.goal,
    acceptance_checks: [
      {
        check_id: "answer",
        kind: "command",
        description: "The plugin answers",
        target: "host",
        required: true,
      },
    ],
    mode: modeOf(options.plugin),
    editable_scope: ["."],
    tool_classes: ["read", "edit", "shell"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
  };
}

const ruleId = (words: readonly string[], readsOnly: boolean): string =>
  `plugin-${createHash("sha256")
    .update(JSON.stringify([words, readsOnly]))
    .digest("hex")
    .slice(0, 16)}`;

/** The exact text of one rule: the command with every word, and examples that the kernel checks when it reads the file. */
function ruleText(words: readonly string[], readsOnly: boolean): string {
  const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
  const line = words.map(quoted).join(" ");
  const short = words.slice(0, -1).map(quoted).join(" ");
  const toml = (text: string) => JSON.stringify(text).replaceAll("\u007f", "\\u007f");
  return [
    "[[command]]",
    `id = ${toml(ruleId(words, readsOnly))}`,
    'decision = "allow"',
    `prefix = [${words.map(toml).join(", ")}]`,
    `reads_only = ${readsOnly}`,
    `reason = ${toml("The SDK starts this program of a plugin in its run.")}`,
    `match = [${toml(line)}]`,
    `not_match = [${toml(short)}]`,
    "",
  ].join("\n");
}

/**
 * Adds the rules of these commands to the rules file of the home. A rule that is there already stays as it is, and the rules of
 * other runs are kept, so a run that is open never loses its commands.
 */
export function writeRules(
  appHome: string,
  commands: readonly (readonly string[])[],
  readsOnly: boolean,
): void {
  if (commands.length === 0)
    throw new OrganError("ERR_MANIFEST", "a run needs at least one command");
  mkdirSync(join(appHome, "config"), { recursive: true, mode: 0o700 });
  const path = join(appHome, "config", "rules.toml");
  const current = existsSync(path) ? readFileSync(path, "utf8") : HEADER;
  const lines = current.endsWith("\n") ? current.slice(0, -1).split("\n") : current.split("\n");
  const present = new Set(
    lines.filter((line) => line.startsWith(BEGIN)).map((line) => line.slice(BEGIN.length)),
  );
  const added: string[] = [];
  for (const words of commands) {
    const id = ruleId(words, readsOnly);
    if (present.has(id)) continue;
    added.push(
      `${BEGIN}${id}`,
      ...ruleText(words, readsOnly)
        .split("\n")
        .filter((line) => line !== ""),
      `${END}${id}`,
    );
  }
  const body = [...lines, ...added].join("\n");
  writeFileSync(path, `${body}\n`, { mode: 0o600 });
}

const HEADER = 'version = 1\npolicy_version = "1.0.0"\n';
const BEGIN = "# begin of the rule ";
const END = "# end of the rule ";

/** The fixed text test of the SDK. It is inline in the words, so it is not a file of the organ. */
const TEXT_TEST = fileURLToPath(new URL("./probes/text-test.mjs", import.meta.url));

/** True for a test that the SDK itself runs on a text-only organ, and so starts no program of the organ. */
export function isTextTest(command: readonly string[]): boolean {
  return command[0] === "organ-sdk" && command[1] === "text-test";
}

/**
 * The words of one test of a plugin. A test is `node <file>.mjs` with arguments, and the file is a program of the plugin that it may start.
 * `organ-sdk text-test <fixture.json>` is the test of a text: the SDK's own program reads the fixture and the text. Both run with the same
 * limits as the host, so a test reads only the folder of the plugin.
 */
export function testWords(plugin: Plugin, command: readonly string[]): string[] {
  const inside = (path: string | undefined): path is string =>
    path !== undefined && !isAbsolute(path) && !path.split("/").includes("..");
  if (isTextTest(command)) {
    const fixture = command[2];
    if (!inside(fixture) || !fixture.endsWith(".json") || command.length !== 3)
      throw new OrganError(
        "ERR_TEST_COMMAND",
        "a text test names one JSON fixture inside the plugin folder",
      );
    const script = readFileSync(TEXT_TEST, "utf8");
    const words = [...nodeWords(plugin), "--input-type=module", "-e", script, "--"];
    return [...words, join(plugin.folder, fixture)];
  }
  const [program, file] = command;
  if (program !== "node" || !inside(file) || !file.endsWith(".mjs"))
    throw new OrganError(
      "ERR_TEST_COMMAND",
      "a test is `node <file>.mjs` or `organ-sdk text-test <fixture.json>`",
    );
  checkMayStart(plugin, file);
  return [...nodeWords(plugin), join(plugin.folder, file), ...command.slice(2)];
}
