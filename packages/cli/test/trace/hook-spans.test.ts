/** A hook span hangs below the call or the turn that it belongs to (plan §15), as the real program writes it around real work. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { metricsOf } from "../../../runtime/src/trace/metrics.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { Around } from "../support/terminal.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { lastSpans } from "./spans.ts";

let shop: Workshop;

/** Allows every call. It reads its whole input first, as the real hooks are told what the call is. */
const ALLOW = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ action: "allow", reason: "εντάξει" }));
});
`;

/** Refuses a task that has the word in it, and allows everything else. */
const REFUSE = ALLOW.replace(
  '{ action: "allow", reason: "εντάξει" }',
  'input.includes("ΑΠΑΓΟΡΕΥΕΤΑΙ") ? { action: "deny", reason: "όχι αυτό" } : { action: "allow", reason: "εντάξει" }',
);

function hook(event: string, program: string): void {
  const hook_id = `trace-${event.toLowerCase()}`;
  const folder = join(shop.at.home, "hooks", hook_id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "hook.mjs"), program);
  const manifest = {
    ...{ hook_id, event, priority: 10, security: false, timeout_ms: 10_000 },
    command: ["node", "hook.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
}

beforeAll(async () => {
  shop = await Workshop.open();
  hook("PreToolUse", ALLOW);
  hook("SessionStart", ALLOW);
  hook("UserPromptSubmit", REFUSE);
  await shop.scene([says(text("Γεια."))]);
  for (const id of ["pretooluse", "sessionstart", "userpromptsubmit"]) {
    const said = await shop.cli(["hooks", "approve", `trace-${id}`], answered("ναι"));
    expect(said.exit, said.err).toBe(0);
  }
});
afterEach(closeReplays);
afterAll(() => shop.close());

const spansOfLastRun = () => lastSpans(shop);

const answered = (line: string): Around => ({
  isTerminal: true,
  replies: [["Let exactly this run", line]],
});

it("a hook around a tool call hangs below that call's span", async () => {
  await shop.modelSays([writes("β.txt", "δύο\n"), says(text("Έγραψα το β.txt."))]);
  // Nobody says yes to its file, so somebody is needed (D219). The trace is there all the same.
  expect((await shop.cli(["run", "Γράψε το β.txt"])).exit).toBe(3);

  const spans = await spansOfLastRun();
  const tool = spans.find((span) => span.name === "harness.tool.exec");
  const hooks = spans.filter(
    (span) => span.name === "harness.hook.exec" && span.attributes.event === "PreToolUse",
  );
  expect(hooks).toHaveLength(1);
  expect(hooks[0]?.parent_span_id).toBe(tool?.span_id);
});

it("the hooks before the first request hang below the first turn, which begins with them", async () => {
  await shop.modelSays([says(text("Γεια."))]);
  expect((await shop.cli(["run", "Πες γεια"])).exit).toBe(0);

  const spans = await spansOfLastRun();
  const [turn, ...others] = spans.filter(({ name }) => name === "harness.turn");
  expect(others).toEqual([]);
  const early = spans.filter(({ name }) => name === "harness.hook.exec");
  // The tests above have set up more than one hook for the second event.
  expect([...new Set(early.map(({ attributes }) => attributes.event))]).toEqual([
    "SessionStart",
    "UserPromptSubmit",
  ]);
  for (const one of early) {
    expect(one.parent_span_id).toBe(turn?.span_id);
    expect(one.start_ns).toBeGreaterThanOrEqual(turn?.start_ns ?? Number.POSITIVE_INFINITY);
  }
  expect(turn?.attributes).not.toHaveProperty("asked_model");
});

it("a task that a hook refuses has its turn too, which says that no model was asked", async () => {
  const server = await shop.modelSays([says(text("Δεν θα το πω."))]);
  expect((await shop.cli(["run", "Κάνε κάτι που ΑΠΑΓΟΡΕΥΕΤΑΙ"])).exit).not.toBe(0);
  expect(server.player.requests).toHaveLength(0);

  const spans = await spansOfLastRun();
  const [turn, ...others] = spans.filter(({ name }) => name === "harness.turn");
  expect(others).toEqual([]);
  expect(turn).toMatchObject({ status: "UNSET", parent_span_id: null });
  expect(turn?.attributes).toMatchObject({ turn_index: 1, asked_model: false, lost_spans: 0 });
  const early = spans.filter(({ name }) => name === "harness.hook.exec");
  expect(early.map((one) => [one.attributes.event, one.attributes.decision])).toEqual([
    ["SessionStart", "allow"],
    ["UserPromptSubmit", "deny"],
  ]);
  for (const one of early) expect(one.parent_span_id).toBe(turn?.span_id);
  // It is no request, so it does not count as one.
  expect(metricsOf(spans).harness_turns_total).toBe(0);
});
