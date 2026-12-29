/**
 * The eight templates. Each one passes every check of the kit on its own kernel, with 11 counted refusals and 2 accepted inputs, and its
 * declared prompt cost is the one that the kernel measured. What a template answers is given to the part of the harness that would take
 * it: the hooks of a run, the scheduler, the gateways.
 */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  momentsAfter,
  parseBlueprint,
  parseExpression,
  type Trigger,
  Zone,
} from "../../cron/src/index.ts";
import { parseOutbound } from "../../gateways/src/core/types.ts";
import { approveHook, readHook, withdrawHook } from "../../hooks/src/index.ts";
import {
  about,
  endScene,
  hooksFor,
  runOf,
  type Scene,
  scene,
} from "../../hooks/test/kernel/support.ts";
import { AT } from "../../hooks/test/support/folder.ts";
import { textFor } from "../../runtime/src/index.ts";
import { loadCases, loadSource, ORGAN_KINDS } from "../src/index.ts";
import { removeFolders } from "./support/folder.ts";
import { failing, kit, KIT_WAIT as WAIT } from "./support/kit.ts";

const TEMPLATES = fileURLToPath(new URL("../../../templates/organs/", import.meta.url));
const folderOf = (kind: string) => join(TEMPLATES, `${kind}_template`);

afterAll(() => removeFolders());

describe("templates", () => {
  it.each(ORGAN_KINDS)(
    "%s_template passes every check of the kit",
    async (kind) => {
      const plugin = loadSource(folderOf(kind));
      expect(plugin.manifest.kind).toBe(kind);
      const conformance = await kit(plugin.folder);
      expect(failing(conformance)).toBe("");
      expect(conformance).toMatchObject({
        passed: true,
        negative_declared: 11,
        negative_trivial: 0,
        negative_total: 11,
        negative_refused: 11,
        // A tool pack comes into use only by a trial, and that one makes its tasks from twelve of these cases.
        positive_accepted: kind === "toolpack" ? 12 : 2,
        // A template costs what it says, so whoever copies it begins with a true number.
        prompt_tokens: plugin.manifest.prompt_cost_tokens,
      });
    },
    WAIT,
  );

  it("each template says for both accepted inputs what the answer is, and asks for no right that it does not use", () => {
    for (const kind of ORGAN_KINDS) {
      const plugin = loadSource(folderOf(kind));
      for (const one of loadCases(plugin).positive) expect(one.answer, kind).toBeDefined();
      expect(plugin.manifest.permissions, kind).toEqual([
        { permission: "process_exec", scopes: ["entry.mjs"] },
      ]);
    }
  });
});

/** The entry of a template, as a function. The kit runs it in the sandbox; here only its answers are looked at. */
async function entryOf<Answer>(kind: string): Promise<(input: unknown) => Promise<Answer>> {
  const place = pathToFileURL(join(folderOf(kind), "entry.mjs")).href;
  return ((await import(place)) as { run: (input: unknown) => Promise<Answer> }).run;
}

describe("the skill template in a run", () => {
  const ID = "skill_hook_template";
  let at: Scene;
  beforeAll(async () => {
    at = await scene();
  }, 120_000);
  afterAll(() => endScene(at), 120_000);

  it(
    "its hook works in the next run without a restart, a run that is open keeps what it had, and a withdrawal counts at once",
    async () => {
      const ask = async (hooks: Awaited<ReturnType<typeof hooksFor>>["hooks"], prompt: string) => {
        const input = about(run, { event: "UserPromptSubmit", prompt, arguments: {} });
        return (await hooks.dispatch(input, new AbortController().signal)).verdict;
      };
      const HIDDEN = "Γεια\u200bσου";
      const { run } = (await runOf(at)).grant;
      const before = (await hooksFor(at, run)).hooks;

      const place = join(at.folder, ID);
      cpSync(folderOf("skill_hook"), place, { recursive: true });
      // The computer of a test has other work too, so the hook gets more time than it needs.
      const manifest = JSON.parse(readFileSync(join(place, "hook.json"), "utf8"));
      writeFileSync(join(place, "hook.json"), JSON.stringify({ ...manifest, timeout_ms: 30_000 }));
      // Lying there is not enough: nothing of it runs before the owner has said yes.
      expect(await ask((await hooksFor(at, run)).hooks, HIDDEN)).toBe("allow");

      await approveHook(at.home, await readHook(place), AT);
      const after = (await hooksFor(at, run)).hooks;
      expect(await ask(after, HIDDEN)).toBe("deny");
      expect(await ask(after, `Γεια σου ${["👩", "👧"].join("\u200d")}, τι κάνεις;`)).toBe("allow");
      expect(await ask(before, HIDDEN)).toBe("allow");

      await withdrawHook(at.home, ID);
      expect(await ask(after, HIDDEN)).toBe("allow");
    },
    WAIT,
  );

  it("its SKILL.md is what a model reads of a skill, without the header", () => {
    const { files } = loadSource(folderOf("skill_hook"));
    const version = {
      artifact_id: "skill-short-answer",
      kind: "skill" as const,
      files: new Map(files.map(({ path, bytes }) => [path, Buffer.from(bytes)])),
    };
    const text = textFor(version, "demo") ?? "";
    expect(text).toMatch(/^# Short answer\n/u);
    expect(text).not.toContain("triggers-el");
  });
});

describe("what a template answers", () => {
  const HOURS = 60;
  const DAY = 24 * HOURS;

  it("the automation is a job that the scheduler takes, and it runs exactly as often as was asked", async () => {
    const run = await entryOf<{ expression: string; blueprint: unknown }>("automation");
    const zone = new Zone("UTC");
    const taken: number[] = [];
    for (let minutes = 5; minutes <= DAY; minutes += 1) {
      const asked = { job: "note", every_minutes: minutes, text: "Γράψε τι έγινε." };
      const answer = await run(asked).catch((error: { code: string }) => error.code);
      if (answer === "ERR_UNEVEN") continue;
      if (typeof answer === "string") throw new Error(`${minutes}: ${answer}`);
      taken.push(minutes);
      expect(parseBlueprint(answer.blueprint)).toEqual({
        format: "cron_blueprint/1",
        kind: "remind",
        text: "Γράψε τι έγινε.",
      });
      parseExpression(answer.expression);
      const trigger: Trigger = { kind: "cron_expression", expression: answer.expression };
      let last = Date.UTC(2026, 11, 24);
      const moments = momentsAfter(trigger, zone, last - 1);
      expect(moments.next().value, answer.expression).toBe(last);
      // Three days, so that the step over midnight is among them.
      while (last < Date.UTC(2026, 11, 27)) {
        const next = moments.next().value as number;
        expect(next - last, answer.expression).toBe(minutes * 60_000);
        last = next;
      }
    }
    expect(taken).toEqual([5, 6, 10, 12, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440]);
  });

  it("the gateway gives a message that the gateways take, and no letter gets lost", async () => {
    const run = await entryOf<{ parts: string[] }>("gateway");
    const family = ["👨", "👩", "👧", "👦"].join("\u200d");
    for (const message of [
      "Γεια",
      "λέξη ".repeat(300).trim(),
      "α".repeat(1300),
      family.repeat(60),
      `${"α".repeat(399)} ${"β".repeat(401)} γ`,
    ]) {
      const asked = { channel: "chat", chat_id: "chat-1", message, key: "answer-1" };
      const { parts } = parseOutbound(
        await run(asked).catch((error: { code: string }) => error.code),
      );
      const letters = (text: string) => [...new Intl.Segmenter("el").segment(text)].length;
      for (const part of parts) expect(letters(part)).toBeLessThanOrEqual(400);
      expect(parts.join("").replaceAll(" ", "")).toBe(message.replaceAll(" ", ""));
    }
  });

  it("the tokenizer is near the count of the kernel, for Greek as for English", async () => {
    const at = await scene();
    try {
      const run = await entryOf<{ tokens: number }>("tokenizer");
      for (const text of [
        "Ο βοηθός διαβάζει το αρχείο και γράφει μια σύντομη περίληψη με τα πιο σημαντικά σημεία.",
        "The assistant reads the file and writes a short summary with the most important points.",
        "Στις 24/12/2026 τρέξε `pnpm test` και γράψε τι άλλαξε στο README.md.",
      ]) {
        const { tokens } = await run({ text });
        const counted = await at.system.call("tokenizer.count", { text });
        expect(tokens / counted.tokens, `${tokens} for ${text}`).toBeGreaterThan(0.6);
        expect(tokens / counted.tokens, `${tokens} for ${text}`).toBeLessThan(1.6);
      }
    } finally {
      await endScene(at);
    }
  }, 120_000);
});
