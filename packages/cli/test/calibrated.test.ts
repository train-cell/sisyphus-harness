/**
 * A model without a tokenizer file, from its first request to a better count (plan H3, H6, M5.6). The program, the kernel and the tokenizer
 * that plays the counter of the provider are real. The clock of the kernel goes on by a day between the runs.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type CountingProvider, countingProvider, textsOf } from "./support/counting-provider.ts";
import { Workshop } from "./support/workshop.ts";
import { lastSpans } from "./trace/spans.ts";

const DAY = 24 * 60 * 60 * 1000;
const DAYS = 10;
const READS = 8;
/** By this day a second model has been asked for two weeks. */
const RENEWED = DAYS + 31 + 15;
/** A window that two runs together do not fit into. */
const SMALL = 10_000;
/** The day of the computer that runs the test stands in a request, and it can end in the middle. */
const TODAY = /Date: [\d-]+/;
const FLAG = "tokenizer.calibrated";
const KEY = "far-key";
const folder = mkdtempSync(join(tmpdir(), "calibrated-"));
const clock = join(folder, "clock");
const pass = (days: number) => writeFileSync(clock, String(days * DAY));

let shop: Workshop;
let provider: CountingProvider;
beforeAll(async () => {
  pass(0);
  vi.stubEnv("HARNESS_CLOCK", clock);
  shop = await Workshop.open();
  // The folder of the project. The model that says this is never asked.
  await shop.scene([says(text("Κανείς δεν με ρώτησε."))]);
  // The model hears which files are new, and the same run has to be the same request ten days later.
  writeFileSync(shop.inProject(".gitignore"), "*\n");
  provider = await countingProvider(shop.at.system, join(folder, "models"), reserved);
  const input = ["sk", "example", "m5".repeat(12)].join("-");
  expect((await shop.cli(["key", "set", KEY], { input })).exit).toBe(0);
  window(128_000);
});
afterAll(async () => {
  await provider?.close();
  await closeReplays();
  await shop.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** The model, with this window. With a key the kernel asks it, and without one the run itself. */
function window(
  context_window: number,
  key: { secret?: string } = {},
  { id = "played", answer = 1_024 } = {},
) {
  const models = [{ id, context_window, max_output_tokens: answer }];
  const base_url = `${provider.url}/v1`;
  shop.models({
    default: `far/${id}`,
    providers: [{ id: "far", dialect: "openai", base_url, models, ...key }],
  });
}

/** Puts these texts into the project and lets the model read one after the other. Gives what the provider got and what the program believed. */
async function reads(name: string, texts: readonly string[]) {
  const files = texts.map((text, at) => {
    writeFileSync(shop.inProject(`${name}-${at}.txt`), `${text}\n`);
    return `${name}-${at}.txt`;
  });
  provider.says([...files.map((read) => ({ read })), { text: "Τα διάβασα." }]);
  const from = provider.asked.length;
  const { exit, out, err } = await shop.cli(["run", "Διάβασε τα αρχεία"]);
  expect(exit, `${out}${err}`).toBe(0);
  // One for each request. Only the kernel has the later clock, so the times of the spans say nothing about their order.
  const counts = (await lastSpans(shop))
    .filter((span) => span.name === "harness.tokenizer.count")
    .sort((one, other) => Number(one.attributes.turn_index) - Number(other.attributes.turn_index));
  expect(counts).toHaveLength(provider.asked.length - from);
  return {
    asked: provider.asked.slice(from),
    believed: counts.map(({ attributes }) => Number(attributes.predicted_tokens)),
    profiles: new Set(counts.map(({ attributes }) => attributes.profile_id)),
    told: `${out}${err}`,
  };
}

const drift = (model_id = "played") =>
  shop.at.system.call("tokenizer.calibrate_drift", { provider_id: "far", model_id });

/** Texts of each kind in turn, others in each run. */
function mixed(part: 1 | 2, run: number): string[] {
  const { english, greek, code, json } = textsOf(part);
  const kinds = [code, greek, json, english, code];
  return Array.from({ length: READS }, (_, at) => {
    const kind = kinds[(at + run) % kinds.length] ?? code;
    return [0, 1].map((more) => kind[(run * READS + at * 2 + more) % kind.length]).join("\n\n");
  });
}

/** The texts of three runs, in as many reads as those of one. */
function long(part: 1 | 2, run: number): string[] {
  const runs = [0, 1, 2].map((more) => mixed(part, run + more));
  return Array.from({ length: READS }, (_, at) => runs.map((texts) => texts[at]).join("\n\n"));
}

/** The first column of what this question finds in the ledger. */
function fromLedger(question: string): unknown[] {
  const ledger = new DatabaseSync(join(shop.at.home, "state/ledger.sqlite"), { readOnly: true });
  const rows = ledger.prepare(question).all();
  ledger.close();
  return rows.map((row) => Object.values(row)[0]);
}

/** What is reserved for the request that is on its way, in the record of the money. */
const reserved = () => fromLedger("SELECT tokens FROM budget_entries WHERE kind = 'reserved'");

it("learns in ten days what the model really counts, and nobody counts with it before the switch is on", async () => {
  const before = await reads("πριν", mixed(2, 0));
  for (let day = 1; day <= DAYS; day += 1) {
    pass(day);
    // Every other day the kernel carries the requests. A server that wants no key is asked by the run, and shows them to the kernel.
    const byKernel = day % 2 === 0;
    window(128_000, byKernel ? { secret: KEY } : {});
    const { asked } = await reads(`μέρα-${day}`, mixed(1, day));
    expect(new Set(asked.map(({ hasKey }) => hasKey))).toEqual(new Set([byKernel]));
    expect(fromLedger("SELECT COUNT(*) FROM token_pairs"), `day ${day}`).toEqual([
      before.asked.length + day * asked.length,
    ]);
  }
  window(128_000);
  const learned = await drift();
  expect(learned).toMatchObject({ is_ready: true, is_switched_on: false, why: "switched_off" });
  expect(learned.error_before_pct).toBeGreaterThan(10);
  expect(learned.error_after_pct).toBeLessThan(2);

  // The same run again: every request, every number that the program believed and every reservation is what it was.
  const off = await reads("πριν", mixed(2, 0));
  const bodies = ({ asked }: typeof off) => asked.map(({ body }) => body.replace(TODAY, ""));
  expect(bodies(off)).toEqual(bodies(before));
  expect(off.believed).toEqual(before.believed);
  expect([...off.profiles]).toEqual(["estimate-without-tokenizer"]);

  expect((await shop.cli(["flags", "set", FLAG, "on"])).exit).toBe(0);
  const on = await reads("πριν", mixed(2, 0));
  expect([...on.profiles]).toEqual(["estimate-calibrated"]);
  // The model gets the same words. Only what the program believes about them is another number, and it is nearer and never below.
  expect(bodies(on)).toEqual(bodies(before));
  const above = ({ asked, believed }: typeof on) =>
    believed.map((tokens, at) => tokens / (asked[at]?.tokens ?? 0));
  expect(Math.min(...above(on))).toBeGreaterThanOrEqual(1);
  expect(Math.max(...above(on))).toBeLessThan(Math.min(...above(before)));
  // Money is reserved for the worst case, and nothing that was learned makes that smaller.
  const reservedIn = ({ asked }: typeof on) => asked.map(({ seen }) => seen);
  expect(reservedIn(before)[0]).toEqual([expect.any(Number)]);
  expect(reservedIn(on)).toEqual(reservedIn(before));
});

it("says in both languages what was learned and what it would have helped, and the doctor names it in one line", async () => {
  const doctor = async () => {
    const { out } = await shop.cli(["doctor", "--no-servers", "--json"]);
    const { checks } = JSON.parse(out) as { checks: { id: string; says: string; next: string }[] };
    return checks.filter(({ id }) => id === "tokens");
  };
  const tokens = async (lang: string, ...words: string[]) => {
    const around = { env: { ...shop.env, LANG: lang } };
    const { out, exit } = await shop.cli(["models", "tokens", ...words], around);
    expect(exit).toBe(0);
    return stripVTControlCharacters(out).replaceAll(/\s+/g, " ");
  };
  expect((await shop.cli(["flags", "set", FLAG, "off"])).exit).toBe(0);
  const learned = await drift();
  expect(learned.worth_it).toBe(0);
  expect(await doctor()).toEqual([]);
  const english = await tokens("en_US.UTF-8", "far/played");
  expect(english).toContain(`from ${learned.pairs} requests`);
  expect(english).toContain("no: it is switched off");
  expect(english).toContain(`→ ${BRAND.command} flags set ${FLAG} on --model played`);
  expect(english).toContain("never in the way");
  const greek = await tokens("el_GR.UTF-8");
  expect(greek).toContain(`από ${learned.pairs} αιτήματα`);
  expect(greek).toContain("όχι: είναι κλειστή");

  // The same texts in a window that they nearly fill: now the plain count is in the way, and shortens a conversation that would have fitted.
  // The large window of the days before is forgotten by then, because a model has only one.
  const { asked } = await reads("πριν", mixed(2, 0));
  pass(DAYS + 31);
  const largest = Math.max(...asked.map((one) => one.tokens));
  window(Math.floor(largest * 1.1));
  await reads("στενά", mixed(2, 0));
  const { worth, worth_it } = await drift();
  expect(worth.too_early).toBeGreaterThan(0);
  expect(worth_it).toBe(worth.near_full + worth.refused + worth.too_early);
  const [line, ...more] = await doctor();
  expect(more).toEqual([]);
  expect(line?.says).toContain("in 30 days the plain count was in the way");
  // A report names no model of the person.
  expect(JSON.stringify(line)).not.toContain("played");
  const shown = await tokens("en_US.UTF-8");
  expect(shown).toContain(`near the end of the window: ${worth.near_full}`);
  expect(shown).toContain(`shortened too early: ${worth.too_early}`);
  const all = await shop.cli(["models", "tokens", "--json"]);
  expect(all.json()).toMatchObject({ models: [{ name: "far/played", worth_it, in_use: false }] });
  expect((await shop.cli(["models", "tokens", "far/other"])).exit).not.toBe(0);

  // Whoever has switched it on needs no advice.
  expect((await shop.cli(["flags", "set", FLAG, "on", "--model", "played"])).exit).toBe(0);
  expect(await doctor()).toEqual([]);
  expect(await tokens("en_US.UTF-8")).toContain("corrected by what the provider has counted");
  expect((await shop.cli(["flags", "set", FLAG, "off", "--model", "played"])).exit).toBe(0);
});

it("shortens a conversation later, because it knows better how much is in the window", async () => {
  expect((await shop.cli(["flags", "set", "context.compaction", "on"])).exit).toBe(0);
  const texts = [...mixed(2, 1), ...mixed(2, 2)];
  window(SMALL);
  const whenShortened = async (is: "on" | "off") => {
    expect((await shop.cli(["flags", "set", FLAG, is, "--model", "played"])).exit).toBe(0);
    const { asked } = await reads("μικρό", texts);
    const at = asked.findIndex(({ tokens }, n) => n > 0 && tokens < (asked[n - 1]?.tokens ?? 0));
    expect(at).toBeGreaterThan(0);
    // The request goes out only when it has room, and the provider has counted it.
    for (const { tokens } of asked) expect(tokens + 1_024).toBeLessThanOrEqual(SMALL);
    return asked[at - 1]?.tokens ?? 0;
  };
  // First with the better count. A conversation that was shortened is full of ids, which no factor fits, and many of them end the count.
  const on = await whenShortened("on");
  expect(on).toBeGreaterThan((await whenShortened("off")) * 1.1);
});

it("counts a plain guess that was wrong near the end of the window, where only the better count lets a request go", async () => {
  // A model that nobody has asked yet, so the conversations of the tests above say nothing about it.
  const id = "renewed";
  const flag = (is: string) => shop.cli(["flags", "set", FLAG, is, "--model", id]);
  window(128_000, {}, { id });
  expect((await flag("on")).exit).toBe(0);
  for (let day = RENEWED - 14; day < RENEWED; day += 1) {
    pass(day);
    // Some days are long. In a short conversation the rules and the tools are most of a request, and say little about the texts.
    await reads(`νέο-${day}`, day % 2 === 0 ? long(1, day) : mixed(1, day));
  }
  expect(await drift(id)).toMatchObject({ is_ready: true, in_use: true });

  // Without this switch a conversation is shortened only when it has to be. With it none comes so near to the end.
  expect((await shop.cli(["flags", "set", "context.compaction", "off"])).exit).toBe(0);
  // Long texts and short answers: between a window that is four fifths full and one without room for the answer lies little.
  const texts = long(2, 0);
  const longest = Math.max(...(await reads("γεμάτο", texts)).asked.map(({ tokens }) => tokens));
  expect((await drift(id)).worth.near_full).toBe(0);
  const full = Math.floor(longest * 1.245);
  const nearEnd = async () => {
    const { asked } = await reads("γεμάτο", texts);
    return asked.filter(({ tokens }) => tokens > full * 0.8).length;
  };
  window(full, {}, { id, answer: 256 });
  const near = await nearEnd();
  expect(near).toBeGreaterThan(0);
  expect((await drift(id)).worth.near_full).toBe(near);

  // With the plain count the same conversation is shortened before it comes so far.
  expect((await flag("off")).exit).toBe(0);
  expect(await nearEnd()).toBe(0);
  expect((await drift(id)).worth.near_full).toBe(near);
  expect((await flag("on")).exit).toBe(0);
});

it("goes back to the plain count when another tokenizer stands behind the name", async () => {
  const id = "renewed";
  window(128_000, {}, { id });
  await provider.counts("yesterday");
  pass(RENEWED);
  const run = await reads("άλλο", mixed(1, 3));
  // It began with what was learned, and ended with the letters.
  expect(run.profiles).toEqual(new Set(["estimate-calibrated", "estimate-without-tokenizer"]));
  // From then on everything is counted from the letters, also what was in the conversation before. The same run again counts only so.
  const plain = await reads("άλλο", mixed(1, 3));
  expect(plain.profiles).toEqual(new Set(["estimate-without-tokenizer"]));
  expect(plain.asked.at(-1)?.tokens).toBe(run.asked.at(-1)?.tokens);
  expect(run.believed.at(-1)).toBe(plain.believed.at(-1));
  expect(await drift(id)).toMatchObject({ is_ready: false, in_use: false, why: "drifted" });
});

it("counts a request that the server has refused as too long, also when the run has asked it without the kernel", async () => {
  window(128_000);
  const { worth } = await drift();
  for (const [refuses, more] of [
    ["unknown model", 0],
    ["the request exceeds the available context size, try increasing it", 1],
  ] as const) {
    provider.says([{ refuses }]);
    expect((await shop.cli(["run", "Πες μου κάτι"])).exit).not.toBe(0);
    expect((await drift()).worth.refused, refuses).toBe(worth.refused + more);
  }
});
