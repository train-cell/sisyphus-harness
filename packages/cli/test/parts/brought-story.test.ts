/**
 * The whole way of a plugin that a person brings (plan §12, addition; §10.3; H3), once, from a copy of the template that everybody begins with to the
 * day when it is gone again: `plugin add` shows its rights and what a trial may use; the person begins the trial, with this program as the arm,
 * stops it, and nothing is lost; it wins, and the person says yes once more; a run uses its tool; it is off and on again; a newer version that
 * names what it puts right comes in its place; and `undo` takes back first that one and then the plugin. The terminal, the kernel, the store,
 * the kit, the sandbox, the engine and the arena are the real ones.
 * stands in: the models, which are outside of us (a server that answers every task of a trial, and a replay server for the runs of the person).
 * The word of the gate is written by the kernel's own function (`Changes.decide`) in the place of the end of a trial, some two thousand attempts:
 * `python/tests/harness_evolve/grow/test_brought_trial.py` has a small one from its beginning to its end.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { growing } from "../grow/played.ts";
import { Changes } from "../support/changes.ts";
import { namesBelow } from "../support/names-below.ts";
import { candidatesOf, GREEK, Strangers, TEMPLATE } from "../support/strangers.ts";
import { type Student, student } from "../support/student.ts";
import { Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";

vi.setConfig({ testTimeout: 1_800_000, hookTimeout: 600_000 });
const ROOT = resolve(import.meta.dirname, "../../../..");
const PACK = "guest-words";
const TOOL = `organ__${PACK}__count_words`;
/** On the screen a question counts only when it was there long enough to be read. */
const SETTLED_MS = 900;
/** The first version passes its own twelve cases, and it does not know the space that keeps two words on one line. */
const [RIGHT, WRONG] = ["args.text.split(/\\s+/u)", "args.text.split(/[ \\n\\t]+/u)"];
const KEPT_TOGETHER = "ένα\u00a0δύο";

const strangers = new Strangers();
let shop: Workshop;
let changes: Changes;
let model: Student;
/** The models of the person: the one of a trial, and the one of a run. */
let [forTrials, forRuns] = ["", ""];

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  await growing(shop);
  model = await student([], () => ({ text: "Δεν ξέρω." }));
  forRuns = readFileSync(join(shop.at.home, "config", "models.json"), "utf8");
  const provider = { id: "local", dialect: "openai", base_url: `${model.url}/v1` };
  const models = [{ id: model.id, context_window: 128_000 }];
  forTrials = JSON.stringify({
    default: `local/${model.id}`,
    providers: [{ ...provider, models }],
  });
  // Who judges a change has to be measured. What a measurement does is no matter here.
  const measured = ["measured", "local", model.id, model.digest, "Q4_K_M"];
  execFileSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "tests.harness_evolve.night.home", shop.at.home, ...measured],
    { cwd: join(ROOT, "python"), stdio: ["ignore", "ignore", "inherit"] },
  );
});
afterAll(async () => {
  strangers.close();
  await closeReplays();
  await model.close();
  await shop.close();
});

const worksWith = (file: string) =>
  writeFileSync(join(shop.at.home, "config", "models.json"), file);
/** A copy of the template as somebody else has changed it. */
function version(number: string, counts: string): string {
  const folder = strangers.folder(join(TEMPLATE, "..", "toolpack_template"), PACK, (organ) => {
    organ.version = number;
  });
  const place = join(folder, "entry.mjs");
  const program = readFileSync(place, "utf8");
  expect(program).toContain(RIGHT);
  writeFileSync(place, program.replace(RIGHT, counts));
  return folder;
}
/** What the tool gives in a run of the person, or that there is none. */
async function counted(input: string): Promise<string> {
  worksWith(forRuns);
  const server = await shop.modelSays([
    calls(call("s-1", "tool_search"), args({ query: "count words" })),
    calls(call("s-2", "tool_search"), args({ load: [TOOL] })),
    calls(call("s-3", "tool_search"), args({ call: TOOL, arguments: { text: input } })),
    says(text("Αυτό ήταν.")),
  ]);
  const done = await shop.cli(["run", "Πόσες λέξεις;", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const last = (server.player.requests.at(-1)?.request.messages ?? [])
    .filter(({ role }) => role === "tool")
    .at(-1)?.text;
  return /\{"result":\d+\}/.exec(last ?? "")?.[0] ?? "none";
}
/** At a real terminal, with an answer to its question. Gives everything that was written. */
async function answers(
  words: readonly string[],
  question: string,
  reply: string,
  language: "el" | "en",
): Promise<string> {
  const env = language === "el" ? { LANG: "el_GR.UTF-8" } : { LANG: "en_US.UTF-8" };
  const at = new Terminal(shop, { words, columns: 100, rows: 40, env });
  try {
    await at.sees(question, 240_000);
    await pause(SETTLED_MS);
    at.type(reply, KEY.enter);
    const { code } = await at.ended;
    expect(code, at.screen.raw).toBe(0);
    return at.screen.raw.replace(/\s+/g, " ");
  } finally {
    await at.close();
  }
}
const changeOf = async (): Promise<string> =>
  (await candidatesOf(shop, PACK))[0]?.candidate_id ?? "none";
/** The attempts of all trials that have ended. */
function ended(): number {
  const trials = join(shop.at.home, "evals", "trials");
  if (!existsSync(trials)) return 0;
  return namesBelow(trials)
    .filter((name) => name.endsWith("attempts.jsonl"))
    .flatMap((name) => readFileSync(join(trials, name), "utf8").split("\n"))
    .filter((line) => /"event": ?"end"/.test(line)).length;
}

it("goes from a folder of the template into use, off and on, to a newer version, and away again", async () => {
  // ---------- the rights and the way are shown, and the person says yes ----------
  worksWith(forTrials);
  const folder = version("0.1.0", WRONG);
  const added = await answers(
    ["plugin", "add", folder, "--license", "MIT"],
    "δικαιώματα;",
    "ναι",
    "el",
  );
  for (const said of ["Πώς μπαίνει σε χρήση:", "ΔΕΝ είναι ακόμα σε χρήση", "άνοιξαν:"])
    expect(added).toContain(said);
  const first = await changeOf();
  expect(await changes.live(PACK)).toBeNull();
  expect(await counted("ένα δύο")).toBe("none");

  // ---------- the person begins the trial and stops it ----------
  worksWith(forTrials);
  const at = new Terminal(shop, {
    ...{ words: ["evolve", "prove", first], columns: 100, rows: 40 },
    env: { LANG: "el_GR.UTF-8" },
  });
  try {
    await at.sees("Να ξεκινήσει τώρα η δοκιμή;", 240_000);
    await pause(SETTLED_MS);
    at.type("ναι", KEY.enter);
    await at.sees(/έγιναν \d+ προσπάθειες/, 1_200_000);
    at.type(KEY.ctrlC);
    const { code } = await at.ended;
    expect(code, at.screen.raw).toBe(130);
    expect(at.screen.raw.replace(/\s+/g, " ")).toContain("Δεν χάθηκε τίποτα");
  } finally {
    await at.close();
  }
  expect(ended()).toBeGreaterThanOrEqual(10);
  expect(model.answers).toBeGreaterThanOrEqual(10);
  // It is on its way, and what was set aside for the rest is still there.
  const state = (await shop.cli(["evolve", "--json"])).json() as { set_aside: object };
  expect(Object.keys(state.set_aside)).toEqual([first]);

  // ---------- it wins, and the person says yes once more ----------
  await changes.wins(first, async () => {
    expect((await changes.story(first)).status).toBe("awaiting_approval");
    await answers(["evolve", "approve", first], "Use this from now on?", "yes", "en");
  });
  expect(await counted("ένα δύο")).toBe('{"result":2}');

  // ---------- off, and on again ----------
  const off = await shop.cli(["plugin", "off", PACK]);
  expect(off.exit, off.out + off.err).toBe(0);
  expect(await counted("ένα δύο")).toBe("none");
  const on = await shop.cli(["plugin", "on", PACK]);
  expect(on.exit, on.out + on.err).toBe(0);
  expect(await counted(KEPT_TOGETHER)).toBe('{"result":1}');

  // ---------- a newer version, with what it puts right ----------
  worksWith(forTrials);
  const newer = version("0.2.0", RIGHT);
  const fixed = join(shop.at.home, "..", "fixed.json");
  const words = (count: number) =>
    Array.from({ length: count }, (_, at) => `λέξη${at}`).join("\u00a0");
  const cases = Array.from({ length: 12 }, (_, at) => ({
    input: { tool: "count_words", args: { text: words(at + 2) } },
    answer: { result: at + 2 },
  }));
  const second = ["plugin", "add", newer, "--license", "MIT"];
  // Without the file nothing could show it, nor with too few cases, and the person reads that before they answer.
  writeFileSync(fixed, JSON.stringify(cases.slice(1)));
  for (const [more, said] of [
    [[], "No trial can show that this version is better than the one in use"],
    [["--fixed", fixed], "a trial needs 12 cases that it puts right, and your file has 11"],
  ] as const) {
    const no = await shop.cli([...second, ...more], {
      ...{ isTerminal: true, replies: [["with these rights?", "n"]] },
    });
    expect(no.exit, no.out + no.err).toBe(3);
    expect(no.screen.replace(/\s+/g, " ")).toContain(said);
  }
  writeFileSync(fixed, JSON.stringify(cases));
  const updated = await answers([...second, "--fixed", fixed], "[y/N]", "yes", "en");
  expect(updated).toContain("0.2.0, in the place of 0.1.0");
  expect(updated).toContain("A trial has to show that it puts them right");
  const later = await changeOf();
  expect(later).not.toBe(first);
  const [change] = await candidatesOf(shop, PACK);
  expect(change).toMatchObject({ mode: "repair_optimize", status: "staged" });
  expect(change?.contract.expected_fixes).toHaveLength(12);
  await changes.wins(later);
  expect(await counted(KEPT_TOGETHER)).toBe('{"result":2}');

  // ---------- back to the one before, and then away ----------
  const back = await answers(["undo", later], "Take this back?", "y", "en");
  expect(back).toContain("taken back");
  expect(await counted(KEPT_TOGETHER)).toBe('{"result":1}');
  const greek = await answers(["undo", first], "Να αναιρεθεί;", "ναι", "el");
  expect(greek).toContain(PACK);
  expect(await changes.live(PACK)).toBeNull();
  expect(await counted("ένα δύο")).toBe("none");
  const list = await shop.cli(["plugins"], { env: { ...shop.env, ...GREEK } });
  expect(list.out).not.toContain(PACK);
  expect(greek).not.toContain(`${BRAND.command} evolve prove`);
});
