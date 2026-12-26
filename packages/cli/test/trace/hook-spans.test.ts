/** A hook span hangs below the tool call that it belongs to (plan §15), as the real program writes it around a real write. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { Around } from "../support/terminal.ts";
import { Workshop, writes } from "../support/workshop.ts";

interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly attributes: Record<string, unknown>;
}

let shop: Workshop;

/** Allows every call. It reads its whole input first, as the real hooks are told what the call is. */
const ALLOW = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ action: "allow", reason: "εντάξει" }));
});
`;

beforeAll(async () => {
  shop = await Workshop.open();
  const folder = join(shop.at.home, "hooks", "trace-allow");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "allow.mjs"), ALLOW);
  const manifest = {
    hook_id: "trace-allow",
    event: "PreToolUse",
    priority: 10,
    security: false,
    timeout_ms: 2000,
    command: ["node", "allow.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
});
afterEach(closeReplays);
afterAll(() => shop.close());

async function spansOfLastRun(): Promise<Span[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const trace_id = runs[0]?.run_id ?? "";
  return (await shop.at.system.call("ledger.query_trace", { trace_id })) as Span[];
}

const answered = (line: string): Around => ({
  isTerminal: true,
  replies: [["Let exactly this run", line]],
});

it("a hook around a tool call hangs below that call's span", async () => {
  await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγραψα το β.txt."))]);
  expect((await shop.cli(["hooks", "approve", "trace-allow"], answered("ναι"))).exit).toBe(0);
  expect((await shop.cli(["run", "Γράψε το β.txt"])).exit).toBe(0);

  const spans = await spansOfLastRun();
  const tool = spans.find((span) => span.name === "harness.tool.exec");
  const hooks = spans.filter(
    (span) => span.name === "harness.hook.exec" && span.attributes.event === "PreToolUse",
  );
  expect(hooks).toHaveLength(1);
  expect(hooks[0]?.parent_span_id).toBe(tool?.span_id);
});
