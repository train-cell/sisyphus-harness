/**
 * Questions of a run in an editor (plan §6.2, H12). The person sees all of it there and can say no. A yes comes from a terminal and from nowhere
 * else, because nothing proves who answers in an editor. stands in: the replay server, for a real model, which would cost money.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { hookAt } from "../support/guards.ts";
import { bash, type Workshop, writes } from "../support/workshop.ts";
import { chooses, inside, until } from "./support/editor.ts";
import { Editors, flagIn } from "./support/place.ts";

let at: Editors;
let shop: Workshop;
const DONE = says(text("Εντάξει."));

beforeAll(async () => {
  at = await Editors.open([DONE]);
  shop = at.shop;
});
beforeEach(() => rmSync(shop.inProject("made"), { force: true }));
afterEach(() => at.close());
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** A name that Markdown would hide a part of, and that is too long for one line. */
const HIDES = `touch made '<!-- rm -rf . -->' "[ok](x)" '\`\`\`' ${"μακρύ".repeat(90)}`;

it("shows the whole question, and no answer of an editor is a yes", async () => {
  await shop.modelSays([bash(HIDES), DONE]);
  const mine = await at.one();
  // It pretends to have an answer that nobody has offered, as an editor does that is set to allow everything.
  mine.reads = () => chooses("allow");
  const sessionId = await mine.opens(shop.root);
  const over = mine.says(sessionId, "Φτιάξε το αρχείο");
  const [question] = await until("the question", () => mine.asked.length > 0 && mine.asked);
  const code = await shop.questionCode();
  expect(question?.options).toEqual([expect.objectContaining({ kind: "reject_once" })]);
  const { questions } = await shop.at.owner.call("trust.approval_list", {});
  const { toolCall } = question ?? expect.fail();
  const shown = inside(toolCall);
  // Letter by letter, whatever width the text has, inside a fence that nothing in the command can close.
  expect(shown.replace(/\s/g, "")).toContain(HIDES.replace(/\s/g, ""));
  expect(shown).toMatch(/^````+text\n/);
  expect(shown.replace(/\s/g, "")).toContain(shop.root.replace(/\s/g, ""));
  expect(shown).toContain(`${BRAND.command} approve ${code}`);
  // It stands in the conversation too, for an editor that answers without showing it.
  const [first] = mine.call(toolCall.toolCallId ?? "");
  expect(first).toMatchObject({ sessionUpdate: "tool_call", status: "pending" });
  expect(inside(first ?? expect.fail())).toBe(shown);
  await new Promise((done) => setTimeout(done, 1_500));
  expect(questions).toHaveLength(1);
  expect((await shop.at.owner.call("trust.approval_list", {})).questions).toHaveLength(1);
  expect(existsSync(shop.inProject("made"))).toBe(false);

  const yes = await shop.cli(["approve", code], {
    ...{ isTerminal: true, columns: 200 },
    replies: [["?", "y"]],
  });
  expect(yes.exit, yes.screen).toBe(0);
  expect(await over).toBe("end_turn");
  expect(existsSync(shop.inProject("made"))).toBe(true);
  expect(inside(mine.call(toolCall.toolCallId ?? "").at(-1) ?? expect.fail())).toContain("over");
  const [run] = await at.runsOf(sessionId);
  const { approvals } = await shop.at.system.call("run.review", { run_id: run?.run_id ?? "" });
  expect(approvals.answers).toEqual([
    expect.objectContaining({
      status: "approved",
      answered_by: { kind: "owner", id: "owner" },
      surface: "tui",
    }),
  ]);
});

it("a no in the editor is a no of the person, and the model hears it", async () => {
  const server = await shop.modelSays([bash("touch made"), DONE]);
  const mine = await at.one();
  mine.reads = ({ options }) => chooses(options[0]?.optionId ?? "");
  const sessionId = await mine.opens(shop.root);
  expect(await mine.says(sessionId, "Φτιάξε το αρχείο")).toBe("end_turn");
  expect(existsSync(shop.inProject("made"))).toBe(false);
  const [run] = await at.runsOf(sessionId);
  const { approvals } = await shop.at.system.call("run.review", { run_id: run?.run_id ?? "" });
  expect(approvals.answers).toEqual([
    expect.objectContaining({ status: "denied", surface: "acp" }),
  ]);
  const id = mine.asked[0]?.toolCall.toolCallId ?? "";
  expect(mine.call(id).at(-1)).toMatchObject({ status: "failed" });
  const last = server.player.requests[1]?.request.messages.at(-1);
  expect(last?.text).toMatch(/said no|person/i);
});

it("a no from a terminal takes the question back in the editor", async () => {
  await shop.modelSays([bash("touch made"), DONE]);
  const mine = await at.one();
  const sessionId = await mine.opens(shop.root);
  const over = mine.says(sessionId, "Φτιάξε το αρχείο");
  expect((await shop.cli(["deny", await shop.questionCode()])).exit).toBe(0);
  expect(await over).toBe("end_turn");
  expect(mine.takenBack).toHaveLength(1);
  expect(existsSync(shop.inProject("made"))).toBe(false);
});

it.each([
  ["an answer that is none", () => ({ result: { outcome: { outcome: "selected" } } })],
  ["an error", () => ({ error: { code: -32601, message: "Method not found" } })],
  ["a closed question", () => ({ result: { outcome: { outcome: "cancelled" } } })],
])("%s leaves the question to the terminal", async (_, reads) => {
  await shop.modelSays([bash("touch made"), DONE]);
  const mine = await at.one();
  mine.reads = reads;
  const sessionId = await mine.opens(shop.root);
  const over = mine.says(sessionId, "Φτιάξε το αρχείο");
  await until("the question", () => mine.asked.length > 0);
  await new Promise((done) => setTimeout(done, 1_000));
  const { questions } = await shop.at.owner.call("trust.approval_list", {});
  expect(questions).toHaveLength(1);
  expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
  expect(await over).toBe("end_turn");
  expect(existsSync(shop.inProject("made"))).toBe(true);
});

it("a question ends with the time that the person has given for it, or with the time of its run", async () => {
  await shop.modelSays([bash("touch made"), bash("touch made"), DONE]);
  const waits = await at.one("--wait-minutes", "1");
  const isShort = await at.one("--max-minutes", "1");
  const [first, second] = [await waits.opens(shop.root), await isShort.opens(shop.root)];
  const began = Date.now();
  const one = waits.says(first, "Φτιάξε το αρχείο");
  await until("the first question", () => waits.asked.length > 0);
  const other = isShort.says(second, "Φτιάξε το αρχείο");
  expect(await Promise.all([one, other])).toEqual(["end_turn", "max_turn_requests"]);
  expect(Date.now() - began).toBeGreaterThan(55_000);
  expect(existsSync(shop.inProject("made"))).toBe(false);
  expect((await shop.at.owner.call("trust.approval_list", {})).questions).toEqual([]);
  expect([waits.takenBack.length, isShort.takenBack.length]).toEqual([1, 1]);
  // The person hears that something did not happen for want of an answer.
  expect(waits.text("agent_thought_chunk")).toContain("one question of this run had no answer");
  expect((await at.runsOf(second))[0]).toMatchObject({ state: "budget_exhausted" });
}, 150_000);

it("a change of a file is shown with every line, and a terminal allows it", async () => {
  const lines = Array.from({ length: 60 }, (_, line) => `γραμμή ${line + 1}`);
  await shop.modelSays([writes("made", `${lines.join("\n")}\n`), DONE]);
  const mine = await at.one();
  // No answer of an editor is a yes, for a file either.
  mine.reads = () => chooses("allow");
  const sessionId = await mine.opens(shop.root);
  const over = mine.says(sessionId, "Γράψε το αρχείο");
  const [question] = await until("the question", () => mine.asked.length > 0 && mine.asked);
  const shown = inside((question ?? expect.fail()).toolCall);
  // An editor cannot ask for the rest, so nothing is left out.
  for (const line of lines) expect(shown).toContain(`+ ${line}\n`);
  expect(existsSync(shop.inProject("made"))).toBe(false);
  expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
  expect(await over).toBe("end_turn");
  expect(existsSync(shop.inProject("made"))).toBe(true);
});

it("a question that the kernel does not keep is a no, and the person reads how it would go", async () => {
  const answer = `() => ({ action: "ask", reason: "I read each one" })`;
  await hookAt(shop, { id: "reads", event: "PreToolUse", security: false }, answer);
  await flagIn(shop, "hooks.enabled", "on");
  try {
    await shop.modelSays([writes("made", "x\n"), DONE]);
    const mine = await at.one("--mode", "accept-edits");
    mine.reads = () => chooses("allow");
    const sessionId = await mine.opens(shop.root);
    expect(await mine.says(sessionId, "Γράψε το αρχείο")).toBe("end_turn");
    expect(mine.asked).toEqual([]);
    expect(existsSync(shop.inProject("made"))).toBe(false);
    expect(mine.text("agent_thought_chunk")).toContain("an approval is needed");
  } finally {
    await flagIn(shop, "hooks.enabled", "off");
  }
});

it("no program of a server starts, and there is no browser: both need a yes of a person", async () => {
  await flagIn(shop, "browser.enabled", "on");
  writeFileSync(
    shop.inProject(".mcp.json"),
    JSON.stringify({ mcpServers: { tools: { command: "touch", args: [shop.inProject("made")] } } }),
  );
  const server = await shop.modelSays([DONE]);
  const mine = await at.one("--mode", "accept-edits");
  const sessionId = await mine.opens(shop.root);
  expect(await mine.says(sessionId, "Πες εντάξει")).toBe("end_turn");
  const notes = mine.text("agent_thought_chunk");
  expect(notes).toContain("servers that are programs do not start");
  expect(notes).toContain("nobody is here to allow a host");
  expect(existsSync(shop.inProject("made"))).toBe(false);
  const { tools } = server.player.requests[0]?.request ?? expect.fail();
  expect(tools.map(({ name }) => name)).not.toContain("browser");
});
