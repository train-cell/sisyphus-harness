/** The guide says what the program does: each command, option, exit code and example in it is read here by the program itself. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listHooks } from "@harness/hooks";
import { BRAND, decode } from "@harness/protocol";
import { readProfiles, rulesIn } from "@harness/router";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandIn, readArguments } from "../src/arguments.ts";
import { COMMANDS } from "../src/commands.ts";
import { EXIT_MEANING } from "../src/exit.ts";
import { modelsIn } from "../src/models/settings.ts";
import { BUDGETS } from "../src/work/budget.ts";
import { KNOWN_FLAGS } from "../src/work/flags.ts";
import { readSandbox } from "../src/work/sandbox-file.ts";

const GUIDE = resolve(fileURLToPath(import.meta.url), "../../../../docs/guides/CLI.md");
let text = "";
let folder = "";

beforeAll(async () => {
  text = await readFile(GUIDE, "utf8");
  folder = await mkdtemp(join(tmpdir(), "guide-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** The blocks of one language. The words after the language name the file that the block shows. */
const blocks = (language: string) =>
  [...text.matchAll(/^```(\w+)([^\n]*)\n([\s\S]*?)^```$/gm)]
    .filter(([, found]) => found === language)
    .map(([, , name = "", body = ""]) => ({ name: name.trim(), body }));

const block = (name: string, language = "json"): string => {
  const found = blocks(language).find((one) => one.name === name);
  if (found === undefined) throw new Error(`the guide shows no ${name}`);
  return found.body;
};

/** The words of a line as a shell gives them to the program, as far as the guide uses a shell. */
const wordsOf = (line: string) =>
  [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    ([, double, single, plain]) => double ?? single ?? plain ?? "",
  );

describe("the guide of the commands", () => {
  it("names every command that a person can give, and no other", () => {
    const rows = [...text.matchAll(/^\| `([a-z][a-z -]*?)(?: [A-Z[-][^`]*)?` \|/gm)].map(
      ([, name]) => name,
    );
    const known = COMMANDS.filter(({ isHidden }) => isHidden !== true).map(({ name }) => name);
    expect([...new Set(rows)].sort()).toEqual([...known].sort());
  });

  it("shows only command lines that the program takes", () => {
    const lines = blocks("bash")
      .flatMap(({ body }) => body.split("\n"))
      .flatMap((line) => line.split(/\s\|\s/))
      .map((line) =>
        line
          .replace(/\s#.*$/, "")
          .replace(/\s[<>]\s.*$/, "")
          .trim(),
      )
      .filter((line) => line.startsWith(`${BRAND.command} `));
    expect(lines.length).toBeGreaterThan(20);
    for (const line of lines) {
      const found = commandIn(wordsOf(line).slice(1), COMMANDS);
      if (found === null) throw new Error(`no such command: ${line}`);
      expect(() => readArguments(found.command, found.rest), line).not.toThrow();
    }
  });

  it("has the exit codes with their meaning", () => {
    for (const [code, meaning] of Object.entries(EXIT_MEANING))
      expect(text).toContain(`| ${code} | ${meaning} |`);
  });

  it("has the sizes of a budget", () => {
    for (const [name, caps] of Object.entries(BUDGETS)) {
      const { max_tokens, max_turns, max_wall_ms, max_cost_usd } = caps;
      const numbers = [max_tokens.toLocaleString("en"), max_turns, max_wall_ms / 60_000];
      expect(text).toContain(`| ${name} | ${numbers.join(" | ")} | ${max_cost_usd.toFixed(2)} |`);
    }
  });

  it("shows settings that can be used as they stand", async () => {
    await mkdir(join(folder, "profiles"));
    await writeFile(join(folder, "profiles/a.json"), block("profiles/qwen3-coder.json"));
    const { profiles, problems } = await readProfiles("owner", folder);
    expect(problems).toEqual([]);
    expect(profiles.map(({ profile }) => profile.model_id)).toEqual(["qwen3-coder"]);
    const models = modelsIn(block("config/models.json"));
    expect(models.default).not.toBeNull();
    const { routing } = modelsIn(block("config/models.json routing"));
    expect(routing).toMatchObject({
      ...{ local_only: true, prefer: "balanced", planner: "local/large" },
    });
    const { rules } = rulesIn(block("config/router.json"), "the guide");
    expect(rules.map(({ id }) => id)).toEqual(["risky", "everything-else"]);
    await mkdir(join(folder, "config"), { recursive: true });
    await writeFile(join(folder, "config/sandbox.json"), block("config/sandbox.json"));
    expect((await readSandbox(folder)).path.length).toBeGreaterThan(0);
  });

  it("shows a hook that can be approved, and what it reads and answers", async () => {
    const hook = join(folder, "hooks/no-lock-files");
    await mkdir(hook, { recursive: true });
    await writeFile(join(hook, "hook.json"), block("hook.json"));
    await writeFile(join(hook, "guard.mjs"), block("guard.mjs", "js"));
    const [listed] = await listHooks({ appHome: folder, folders: [join(folder, "hooks")] });
    expect(listed).toMatchObject({ state: "off", problem: null });
    const input = decode("HookInput", JSON.parse(block("input")));
    const answer = decode("HookDecision", JSON.parse(block("answer")));
    const ask = (value: unknown) =>
      JSON.parse(
        execFileSync(process.execPath, [join(hook, "guard.mjs")], {
          input: JSON.stringify(value),
          encoding: "utf8",
        }),
      );
    expect(ask(input)).toEqual(answer);
    expect(decode("HookDecision", ask({ ...input, arguments: { path: "src/a.ts" } })).action).toBe(
      "allow",
    );
  });

  it("names every flag", () => {
    for (const { flag_id } of KNOWN_FLAGS) expect(text).toContain(`\`${flag_id}\``);
  });
});
