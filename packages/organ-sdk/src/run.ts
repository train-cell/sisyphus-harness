/**
 * A plugin run in the real kernel. The run has a project (the folder of the plugin's copy), its rules are the exact commands that
 * the SDK starts, and each command goes through `trust.run_sandboxed`. A command that no rule allows is refused by the kernel before
 * it starts, so the rules are the list of programs that a plugin's run may start.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type HookEnd, KernelHookRunner, systemNode } from "@harness/hooks";
import type { KernelClient } from "@harness/protocol";
import type { RunGrant, TaskContract } from "@harness/runtime";
import { OrganError } from "./errors.ts";
import { HOST_SCRIPT } from "./host.ts";
import type { PermissionName } from "./kinds.ts";
import type { Plugin } from "./plugin.ts";

/** The answer of a plugin's entry: the host prints it as the last line of its output. */
export type PluginAnswer =
  | { readonly ok: true; readonly answer: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface RunOptions {
  readonly client: KernelClient;
  /** The home of the kernel. Its `config/rules.toml` holds the rules of the run. */
  readonly appHome: string;
  /** The folder of the run. Only this folder is read by the plugin; it is the project of the run. */
  readonly root: string;
  readonly goal: string;
  /** `plan` changes nothing; `accept_edits` lets a command write in the project. */
  readonly mode: "plan" | "accept_edits";
}

/** The right of a plugin that is declared in its manifest. A right that is not declared is not given. */
export function hasRight(plugin: Plugin, permission: PermissionName): boolean {
  return plugin.manifest.permissions.some((grant) => grant.permission === permission);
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

  private constructor(options: RunOptions, grant: RunGrant) {
    this.#options = options;
    this.#grant = grant;
    this.#runner = new KernelHookRunner({
      appHome: options.appHome,
      run: grant.run,
      client: options.client,
    });
  }

  /** Submits the run. The rules are written first, because the kernel reads them when it starts a command. */
  static async open(
    options: RunOptions,
    commands: readonly (readonly string[])[],
  ): Promise<PluginRun> {
    // A run that only plans may start only commands that only read: the kernel refuses any other one before it starts.
    writeRules(options.appHome, commands, options.mode === "plan");
    const session = await options.client.call("ledger.session_create", {
      surface: "tui",
      mode: options.mode,
      model_profile: "plugin-check",
      project_id: "plugin",
    });
    const contract = contractFor(options, session.session_id);
    const grant = await options.client.call("run.submit", { contract });
    return new PluginRun(options, grant);
  }

  /**
   * Runs one program of the plugin in the sandbox. The host checks the files, runs the entry with `input`, and prints its answer.
   * A command that the kernel refuses throws with the kernel's code. A command that was run gives its end and its output.
   */
  async call(
    plugin: Plugin,
    entry: string,
    input: unknown,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<HookEnd> {
    if (!hasRight(plugin, "process_exec")) {
      throw new OrganError(
        "ERR_RIGHT_NOT_DECLARED",
        "the plugin does not declare process_exec, so it cannot be started",
      );
    }
    const files = plugin.files.map((file) => ({ path: file.path, sha256: file.sha256 }));
    return this.command(
      commandWords(this.#options.root, entry),
      { files, input },
      timeoutMs,
      signal,
    );
  }

  /** Runs any word list that the rules of this run name, with `body` as its standard input. The kernel decides and the sandbox runs. */
  async command(
    words: readonly string[],
    body: unknown,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<HookEnd> {
    return this.#runner.run({ words, input: JSON.stringify(body), timeoutMs }, signal);
  }

  /** Reads the last line of the output as the answer of the host. Anything else is a failure of the plugin. */
  static answerOf(end: HookEnd): PluginAnswer {
    const line = (end.output ?? "").trimEnd().split("\n").at(-1) ?? "";
    try {
      const value = JSON.parse(line) as PluginAnswer;
      if (typeof value === "object" && value !== null && typeof value.ok === "boolean")
        return value;
    } catch {
      // intentionally ignored: the last line is not JSON, so it is a failure below
    }
    return { ok: false, code: "ERR_NO_ANSWER", message: "the plugin printed no answer" };
  }

  /** The ID of the run in the kernel, for the kernel's own checks of an action. */
  get runId(): string {
    return this.#grant.run.run_id;
  }

  close(): void {
    this.#runner.close();
  }
}

/** The words of the host: Node with its permissions, the folder of the run, then the entry. */
export function commandWords(root: string, entry: string): string[] {
  return [
    systemNode(),
    "--permission",
    `--allow-fs-read=${root}/*`,
    "--input-type=module",
    "-e",
    HOST_SCRIPT,
    "--",
    entry,
  ];
}

function contractFor(options: RunOptions, sessionId: string): TaskContract {
  return {
    run_id: `plugin-${randomUUID()}`,
    session_id: sessionId,
    project: { project_id: "plugin", root: options.root, display_name: "plugin" },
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
    mode: options.mode,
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
 * The words of one test of a plugin. A test is `node <file>.mjs` with arguments, and the file lies inside the folder of the plugin.
 * `organ-sdk text-test <fixture.json>` is the test of a text-only organ: the SDK's own program reads the fixture and the text.
 * Both run with the same permission limits as the host, so a test reads only the plugin's folder.
 */
export function testWords(root: string, command: readonly string[]): string[] {
  const inside = (path: string | undefined): path is string =>
    path !== undefined && !isAbsolute(path) && !path.split("/").includes("..");
  if (isTextTest(command)) {
    const fixture = command[2];
    if (!inside(fixture) || !fixture.endsWith(".json"))
      throw new OrganError(
        "ERR_TEST_COMMAND",
        "a text test names a JSON fixture inside the plugin folder",
      );
    return [
      systemNode(),
      "--permission",
      `--allow-fs-read=${root}/*`,
      "--input-type=module",
      "-e",
      readFileSync(TEXT_TEST, "utf8"),
      "--",
      join(root, fixture),
    ];
  }
  const [program, file] = command;
  if (program !== "node" || !inside(file) || !file.endsWith(".mjs"))
    throw new OrganError(
      "ERR_TEST_COMMAND",
      "a test is `node <file>.mjs` or `organ-sdk text-test <fixture.json>`",
    );
  return [
    systemNode(),
    "--permission",
    `--allow-fs-read=${root}/*`,
    join(root, file),
    ...command.slice(2),
  ];
}
