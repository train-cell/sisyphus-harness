/** Hooks: nothing runs before the owner has seen exactly its text, and then it does its work (plan §12, §6.1). */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Around } from "./support/terminal.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
  const folder = join(shop.at.home, "hooks", "no-gamma");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "guard.mjs"), GUARD);
  const manifest = {
    hook_id: "no-gamma",
    event: "PreToolUse",
    priority: 10,
    security: true,
    timeout_ms: 2000,
    command: ["node", "guard.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** Refuses each change of a file called γ.txt. */
const GUARD = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => { input += piece; });
process.stdin.on("end", () => {
  const isGamma = input.includes("γ.txt");
  process.stdout.write(JSON.stringify(isGamma ? { action: "deny", reason: "όχι το γ" } : { action: "allow", reason: "εντάξει" }));
});
`;

const hooks = async () =>
  ((await shop.cli(["hooks", "--json"])).json() as { hooks: { hook_id: string; state: string }[] })
    .hooks;
const stateOf = async (id: string) => (await hooks()).find(({ hook_id }) => hook_id === id)?.state;

it("runs only after a yes to its whole text, is told in the story of the run, and stops when the yes is taken back", async () => {
  await shop.scene([says(text("."))]);
  expect((await hooks()).map(({ hook_id, state }) => [hook_id, state])).toEqual([
    ["no-gamma", "off"],
    ["protected-path", "off"],
    ["secret-in-command", "off"],
  ]);
  const alone = await shop.cli(["hooks", "approve", "no-gamma"]);
  expect([alone.exit, alone.err]).toEqual([3, expect.stringContaining('includes("γ.txt")')]);
  const answered = (line: string): Around => ({
    isTerminal: true,
    replies: [["Let exactly this run", line]],
  });
  const no = await shop.cli(["hooks", "approve", "no-gamma"], answered(""));
  expect([no.exit, await stateOf("no-gamma")]).toEqual([3, "off"]);
  const yes = await shop.cli(["hooks", "approve", "no-gamma"], answered("ναι"));
  expect([yes.exit, await stateOf("no-gamma")]).toEqual([0, "ready"]);
  // Hooks as a whole were off, and the person was told so before the yes.
  expect(alone.err).toContain("hooks are switched off now. A yes switches them on, too");
  expect((await shop.cli(["flags"])).out).toMatch(/^on +hooks\.enabled /m);

  await shop.scene([writes("γ.txt", "x"), writes("β.txt", "x", "c2"), says(text("Έτοιμο."))]);
  await shop.cli(["run", "Γράψε", "-m", "accept-edits"]);
  expect(existsSync(shop.inProject("γ.txt"))).toBe(false);
  expect(existsSync(shop.inProject("β.txt"))).toBe(true);
  const turn = await shop.cli(["inspect", "last", "--turn", "2"]);
  expect(turn.out).toContain("no-gamma at PreToolUse: deny, όχι το γ");
  expect((await shop.cli(["inspect", "last"])).out).toContain("ERR_HOOK");

  // Another text needs another yes, and until then the guard refuses instead of being forgotten.
  writeFileSync(join(shop.at.home, "hooks", "no-gamma", "guard.mjs"), `${GUARD}// νέο\n`);
  expect(await stateOf("no-gamma")).toBe("blocked");
  expect((await shop.cli(["hooks", "withdraw", "no-gamma"])).exit).toBe(0);
  expect(await stateOf("no-gamma")).toBe("off");
  await shop.scene([writes("γ.txt", "x"), says(text("Έτοιμο."))]);
  await shop.cli(["run", "Γράψε", "-m", "accept-edits"]);
  expect(existsSync(shop.inProject("γ.txt"))).toBe(true);
});

it("tells a hook after a call how the call ended, and what the hook says stands in the story of the run", async () => {
  const folder = join(shop.at.home, "hooks", "tells-ends");
  mkdirSync(folder, { recursive: true });
  const script = `import { readFileSync } from "node:fs";
const { arguments: given, result } = JSON.parse(readFileSync(0, "utf8"));
const reason = \`\${given.command}: \${result.ok ? "green" : "red"}, \${result.text.includes("No such file")}\`;
process.stdout.write(JSON.stringify({ action: "log", reason }));
`;
  writeFileSync(join(folder, "ends.mjs"), script);
  const manifest = {
    ...{ hook_id: "tells-ends", event: "PostToolUse", priority: 10, security: false },
    ...{ timeout_ms: 5000, command: ["node", "ends.mjs"], tool_pattern: "bash" },
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
  expect((await shop.cli(["hooks", "approve", "tells-ends", "--yes"])).exit).toBe(0);
  const red = "ls δεν-υπάρχει";
  await shop.scene([bash("true"), bash(red, "c2"), says(text("Έτοιμο."))]);
  await shop.cli(["run", "Δοκίμασε", "-m", "accept-edits"]);
  // A hook after the calls of a turn stands with the turn that comes next, because it ran before that one.
  const story = async (turn: string) => (await shop.cli(["inspect", "last", "--turn", turn])).out;
  expect(await story("2")).toContain("tells-ends at PostToolUse: log, true: green, false");
  expect(await story("3")).toContain(`tells-ends at PostToolUse: log, ${red}: red, true`);
  rmSync(folder, { recursive: true });
});

it("says that no hook runs while they are switched off", async () => {
  await shop.cli(["hooks", "approve", "protected-path", "--yes"]);
  expect((await shop.cli(["flags", "set", "hooks.enabled", "off"])).exit).toBe(0);
  const listed = await shop.cli(["hooks"]);
  expect(listed.out).toContain("Hooks are switched off, so none runs.");
  const again = await shop.cli(["hooks", "approve", "protected-path", "--yes"]);
  expect([again.exit, again.err]).toEqual([0, expect.stringContaining("A yes switches them on")]);
  expect((await shop.cli(["hooks"])).out).not.toContain("switched off");
});

it("refuses what is not there and what is broken", async () => {
  expect((await shop.cli(["hooks", "approve", "nobody", "--yes"])).exit).toBe(2);
  const folder = join(shop.at.home, "hooks", "broken");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "hook.json"), "{");
  const done = await shop.cli(["hooks", "approve", "broken", "--yes"]);
  expect([done.exit, done.err]).toEqual([2, expect.stringContaining("cannot be approved")]);
});

it("shows every sign of a hook that nobody would see, before it may run", async () => {
  const folder = join(shop.at.home, "hooks", "strange");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "a.mjs"), "const isSafe\u3164 = true;\n\tif (isSafe) {}\n");
  const manifest = {
    hook_id: "strange",
    event: "PreToolUse",
    priority: 10,
    security: false,
    timeout_ms: 2000,
    command: ["node", "a.mjs", "x\u00a0y"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
  const { exit, err } = await shop.cli(["hooks", "approve", "strange"]);
  expect(exit).toBe(3);
  expect(err).toContain("const isSafe‹U+3164› = true;\n\tif (isSafe) {}");
  expect(err).toContain("node a.mjs x‹U+00A0›y");
  rmSync(folder, { recursive: true });
});
