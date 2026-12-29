/**
 * With `context.kept_summary` a conversation that was made shorter stays short for the tasks after it (plan §7.3, §19.9 round 1): the next one goes on with what the last
 * request had, so nothing is summarized twice and the cache of the provider still has it. Real runs over the real kernel.
 * stands in: the replay server, for a model, which would cost money.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { ShortenWishes } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { ContextNow } from "../src/show/context-now.ts";
import { storedFlags } from "../src/work/flags.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

const OLD = "γραμμή 77 του αρχείου";
const GOALS = ["Διάβασε το μεγάλο αρχείο", "Πες το με δύο λέξεις", "Και τώρα με μία"] as const;
const FLAG = "context.kept_summary";
const RULES = "context.triggered_rules";
const NEW_TASK = "A new task begins.";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
const keeps = async (value: "on" | "off") =>
  expect((await shop.cli(["flags", "set", FLAG, value])).exit).toBe(0);
beforeEach(() => keeps("on"));
beforeEach(async () => {
  await shop.scene([says(text("Κανείς δεν με ρώτησε."))]);
  const lines = Array.from({ length: 150 }, (_, at) => `γραμμή ${at} του αρχείου`);
  writeFileSync(shop.inProject("μεγάλο.txt"), `${lines.join("\n")}\n`);
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** One task, and the messages of each request that it has made, without the prompt. */
async function task(turns: unknown[], ...words: string[]) {
  const server = await shop.modelSays(turns);
  const done = await shop.cli(["run", ...words]);
  expect(done.exit, flat(done)).toBe(0);
  return server.player.requests.map(({ request }) =>
    request.messages.filter(({ role }) => role !== "system"),
  );
}
const reads = () => [
  calls(call("c1", "read"), args({ path: "μεγάλο.txt" })),
  says(text("Έχει γραμμές.")),
];
const said = (words: string) => [says(text(words))];
const sessionId = async () =>
  (await shop.at.system.call("ledger.session_list", { limit: 1 })).sessions[0]?.session_id ?? "";
const askForLess = async () =>
  new ShortenWishes(shop.at.system, await sessionId()).ask(randomUUID());

/** A first task that has read the long file, and a second one before which the person has asked for less. Gives the last request. */
async function shortened(...words: string[]) {
  await task(reads(), GOALS[0]);
  await askForLess();
  const [last = []] = await task(said("Πολλές γραμμές."), "--continue", GOALS[1], ...words);
  expect(JSON.stringify(last)).toContain("session_state");
  expect(JSON.stringify(last)).not.toContain(OLD);
  return last;
}

it("the task after the shortened one goes on with it, letter by letter, and hears what is new in its contract", async () => {
  const before = await shortened();
  const [now = []] = await task(said("Γραμμές."), "--continue", GOALS[2]);
  expect(now.slice(0, before.length)).toEqual(before);
  const whole = JSON.stringify(now);
  expect(whole).not.toContain(OLD);
  expect(whole.split("<session_state").length).toBe(2);
  for (const goal of GOALS) expect(whole).toContain(goal);
  // The state at the beginning is of the task before. What is different now stands behind its last answer, once.
  const run_id = (await shop.at.system.call("run.list", { limit: 1 })).runs[0]?.run_id ?? "";
  const news = now.filter((message) => message.text.includes(NEW_TASK));
  expect(news).toHaveLength(1);
  expect(news[0]?.text).toContain(run_id);
  expect(news[0]?.text).not.toContain(GOALS[2]);
  expect(now.slice(before.length, before.length + 3)).toMatchObject([
    { role: "assistant", text: "Πολλές γραμμές." },
    news[0],
    { role: "user", text: GOALS[2] },
  ]);
  // `context` says so for this run too.
  const kept = (await shop.cli(["context", "--json"])).json() as ContextNow;
  expect(kept.run_id).toBe(run_id);
  expect(kept.was_shortened).toBe(true);
  expect(kept.parts.map(({ name }) => name)).toEqual(["prompt", "talk"]);
});

it("so does the one after that, and a second shortening leaves the news of the tasks out and keeps their words", async () => {
  await shortened();
  const [third = []] = await task(said("Γραμμές."), "--continue", GOALS[2]);
  const [fourth = []] = await task(said("Ναι."), "--continue", "Σίγουρα;");
  expect(fourth.slice(0, third.length)).toEqual(third);
  expect(fourth.filter((message) => message.text.includes(NEW_TASK))).toHaveLength(2);
  await askForLess();
  const [fifth = []] = await task(said("Ναι."), "--continue", "Τελείωσες;");
  const [state] = fifth;
  expect(state?.text).toContain('<session_state epoch="2">');
  expect(JSON.stringify(fifth)).not.toContain(NEW_TASK);
  for (const goal of GOALS) expect(JSON.stringify(fifth)).toContain(goal);
});

it("a task that may change files after a plan is told so, because the state at the beginning says that nothing may be changed", async () => {
  await task(reads(), GOALS[0]);
  await askForLess();
  const [plan = []] = await task(said("Σχέδιο."), "--continue", GOALS[1], "--mode", "plan");
  expect(plan[0]?.text).toContain("Nothing may be changed.");
  const [now = []] = await task(said("Έγινε."), "--continue", GOALS[2], "--mode", "accept-edits");
  expect(now[0]?.text).toContain("Nothing may be changed.");
  const [news = ""] = now.map((message) => message.text).filter((said) => said.includes(NEW_TASK));
  expect(news).toContain(NEW_TASK);
  expect(news).toContain('"active_constraints":["May change: .');
  expect(news).toContain('"mode":"accept_edits"');
});

it("a rule that woke up before the shortening still holds, and the note does not take it away", async () => {
  expect((await shop.cli(["flags", "set", RULES, "on"])).exit).toBe(0);
  await task([says(text("It should "), text("work now.")), ...reads()], GOALS[0]);
  await askForLess();
  await task(said("Πολλές γραμμές."), "--continue", GOALS[1]);
  const [now = []] = await task(said("Γραμμές."), "--continue", GOALS[2]);
  expect((await shop.cli(["flags", "set", RULES, "off"])).exit).toBe(0);
  expect(now[0]?.text).toContain("Rule say-what-you-ran (from the program): ");
  const [note = ""] = now.map((message) => message.text).filter((said) => said.includes(NEW_TASK));
  expect(note).toContain("active_contract");
  expect(note).not.toContain("active_constraints");
});

it("without the switch every message comes again, as the guide says, and the switch counts what it did", async () => {
  const used = async () => {
    const flags = await storedFlags(shop.at.system);
    return flags.find(({ flag_id }) => flag_id === FLAG)?.times_fired_30d ?? 0;
  };
  await shortened();
  const before = await used();
  await task(said("Γραμμές."), "--continue", GOALS[2]);
  expect(await used()).toBe(before + 1);
  await keeps("off");
  const [now = []] = await task(said("Ναι."), "--continue", "Σίγουρα;");
  expect(JSON.stringify(now)).toContain(OLD);
  expect(JSON.stringify(now)).not.toContain("session_state");
  expect(JSON.stringify(now)).not.toContain(NEW_TASK);
});

it("a fork gets every message again", async () => {
  await shortened();
  const { runs } = await shop.at.system.call("run.list", { origin_id: "user", limit: 1 });
  const forked = await shop.cli(["fork", runs[0]?.run_id ?? "", "--json"]);
  expect(forked.exit, forked.err).toBe(0);
  const { session_id } = forked.json() as { session_id: string };
  const [now = []] = await task(said("Γραμμές."), "--session", session_id, GOALS[2]);
  expect(JSON.stringify(now)).toContain(OLD);
  expect(JSON.stringify(now)).not.toContain("session_state");
});

it("another model gets every message again, because it may read more at once", async () => {
  await shortened();
  const server = await shop.modelSays(said("Γραμμές."));
  const models = ["replay-model", "other-model"].map((id) => ({
    ...{ id, context_window: 128_000, max_output_tokens: 4_096 },
  }));
  const provider = { id: "replay", dialect: "openai", base_url: `${server.url}/v1`, models };
  shop.models({ default: "replay/replay-model", providers: [provider] });
  const other = ["--continue", GOALS[2], "--model", "replay/other-model"];
  const whole = JSON.stringify((await task(said("Γραμμές."), ...other))[0]);
  expect(whole).toContain(OLD);
  expect(whole).not.toContain("session_state");
  expect(whole).not.toContain(NEW_TASK);
});
