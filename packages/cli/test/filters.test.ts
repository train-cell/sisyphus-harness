/** Output filters in real runs: the model reads what failed and where, and the whole output is one handle away (plan 8.4). */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import type { ContractTypes } from "@harness/protocol";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("x"))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const SAMPLES = new URL("../../../crates/harness-tokenizer/tests/filters/", import.meta.url);
const flag = (value: "on" | "off") => shop.cli(["flags", "set", "context.output_filters", value]);
/** What the model has read of its last call. */
const readBy = (server: ReplayServer) =>
  server.player.requests.at(-1)?.request.messages.findLast(({ role }) => role === "tool")?.text ??
  "";
const tokensOf = async (shown: string) =>
  (await shop.at.system.call("tokenizer.count", { text: shown, serialized: false })).tokens;

/** What the model reads of `cat` over one file. */
async function shown(name: string, value: "on" | "off"): Promise<string> {
  await flag(value);
  const server = await shop.modelSays([bash(`cat ${name}`), says(text("Είδα."))]);
  const done = await shop.cli(["run", `Δες το ${name}`]);
  expect([done.exit, done.err.includes("shorten")]).toEqual([0, false]);
  return readBy(server);
}

describe("a real output", () => {
  it.each([
    ["pytest-v.txt", "pytest", ["tests/test_totals.py:19: AssertionError", "assert 350 == 1250"]],
    ["vitest-v.txt", "vitest", [".test.", "AssertionError"]],
  ])(
    "of %s has the failing check, its place and its difference in fewer tokens",
    async (name, format, parts) => {
      copyFileSync(new URL(name, SAMPLES), shop.inProject(name));
      const [off, on] = [await shown(name, "off"), await shown(name, "on")];
      for (const part of parts) expect(on).toContain(part);
      expect(on).toMatch(new RegExp(`\\[${format}: \\d+ of \\d+ lines\\. Left out: .*\\d`));
      expect(on.match(/evidence:\/\/[0-9a-f]{64}/g)).toHaveLength(1);
      expect(await tokensOf(on)).toBeLessThan((await tokensOf(off)) / 2);
    },
  );

  it("without a known format is cut at both ends, with a mark that says so", async () => {
    const lines = Array.from({ length: 4_000 }, (_, at) => `γραμμή ${at} 🐑`);
    writeFileSync(shop.inProject("άγνωστο.txt"), `${lines.join("\n")}\n`);
    const on = await shown("άγνωστο.txt", "on");
    expect(on).toContain("[an unknown format: ");
    expect(on).toContain("nobody has looked at them");
    expect([on.includes("γραμμή 0 🐑"), on.includes("γραμμή 3999 🐑")]).toEqual([true, true]);
    expect(on).not.toContain("\ufffd");
  });

  it("of which a terminal hides a line has a handle, although all of it fits", async () => {
    const steps = Array.from({ length: 80 }, (_, at) => `10:00:01 INFO βήμα ${at} έγινε`);
    const hidden = "10:01:01 ERROR διπλή πληρωμή\r10:01:01 INFO όλα καλά";
    writeFileSync(shop.inProject("import.log"), `${[...steps, hidden].join("\n")}\n`);
    const on = await shown("import.log", "on");
    expect(on).toMatch(
      /Left out: 1 texts that a terminal does not show\. All of it: read evidence:\/\//,
    );
    expect(on).toContain("INFO όλα καλά");
  });
});

it.each(["off", "on"] as const)("the same repair is found with the filters %s", async (value) => {
  await flag(value);
  copyFileSync(new URL("pytest-v.txt", SAMPLES), shop.inProject("log.txt"));
  const file = `totals-${value}.py`;
  // The recorded model repairs only when it has read which check fails, where, and what was expected.
  const repair = writes(file, "repaired\n", "c2");
  const server = await shop.modelSays([
    bash("cat log.txt"),
    { ...repair, when: { contains: "assert 350 == 1250" } },
    { ...says(text("Έτοιμο.")), when: { contains: "tests/test_totals.py:19: AssertionError" } },
  ]);
  const check = ["--check", `grep -q repaired ${file}`];
  const done = await shop.cli(["run", "Διόρθωσέ το", "-m", "accept-edits", ...check, "--json"]);
  expect((done.json() as ContractTypes["ResultReceipt"]).terminal_state).toBe("succeeded");
  expect(server.player.remaining()).toBe(0);
});

it("a model that asks for the rest again and again leaves evidence against the filter", async () => {
  copyFileSync(new URL("pytest-v.txt", SAMPLES), shop.inProject("log.txt"));
  const first = await shown("log.txt", "on");
  const [handle = ""] = first.match(/evidence:\/\/[0-9a-f]{64}/) ?? [];
  const page = (id: string, from: number) => calls(call(id, "read"), args({ path: handle, from }));
  const server = await shop.modelSays([
    bash("cat log.txt"),
    page("c2", 1),
    page("c3", 60),
    says(text("Είδα.")),
  ]);
  const done = await shop.cli(["run", "Δες το ξανά", "--json"]);
  const receipt = done.json() as ContractTypes["ResultReceipt"];
  expect(receipt.terminal_state).toBe("succeeded");
  // The handle opens the whole output: lines of passing checks, which the short one has only counted.
  const passing = readFileSync(new URL("pytest-v.txt", SAMPLES), "utf8").split("\n")[70] ?? "";
  expect(passing).toContain("PASSED");
  expect(first).not.toContain(passing);
  expect(readBy(server)).toContain(passing);
  const { events } = await shop.at.system.call("run.events", {
    run_id: receipt.run_id,
    after_seq: 0,
    limit: 500,
  });
  const asked = events.filter(({ payload }) => payload.phase === "filter_asked");
  expect(asked.map(({ payload }) => payload)).toEqual([
    expect.objectContaining({ filter: "pytest", asked: 2, outputs: 1, evidence: handle }),
  ]);
});
