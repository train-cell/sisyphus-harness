/** `/name words`: commands and skills by their name (plan §7.7). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let server: ReplayServer;

function file(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
const skill = (name: string, body: string, more = "") =>
  `---\nname: ${name}\ndescription: Για δοκιμή\n${more}---\n${body}\n`;

beforeAll(async () => {
  shop = await Workshop.open();
  const { home } = shop.at;
  file(home, "commands/both.md", "Δικό μου κείμενο $ARGUMENTS\n");
  file(home, "skills/μετρημα/SKILL.md", skill("μέτρημα", "Μέτρα πρώτα."));
});
beforeEach(async () => {
  server = await shop.scene([says(text("Έτοιμο."))]);
  file(shop.root, ".claude/commands/review.md", "---\ndescription: x\n---\nΔες το $1 για λάθη.\n");
  file(shop.root, ".claude/commands/both.md", "Κείμενο του έργου\n");
  file(
    shop.root,
    ".agents/skills/hand/SKILL.md",
    skill("hand", "Με το χέρι.", "disable-model-invocation: true\n"),
  );
});
afterEach(closeReplays);
afterAll(() => shop.close());

const goalOfLast = async () => {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  return (await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" })).contract.goal;
};

it.each([
  [
    ["/review", '"α β.ts"'],
    "Δες το α β.ts για λάθη.",
    ".claude/commands/review.md (of the project)",
  ],
  [["/own:both τώρα"], "Δικό μου κείμενο τώρα", "commands/both.md (your own)"],
  [["/project:both"], "Κείμενο του έργου", "of the project"],
  [["/hand", "το αρχείο"], "Με το χέρι.", ".agents/skills/hand"],
  [["/μέτρημα".normalize("NFD")], "Μέτρα πρώτα.", "your own"],
])("%j sends its text", async (words, sent, from) => {
  const done = await shop.cli(["run", ...words]);
  expect([done.exit, done.err]).toEqual([0, expect.stringContaining(from)]);
  const goal = await goalOfLast();
  expect(goal.startsWith(words.join(" "))).toBe(true);
  expect(goal).toContain(sent);
  expect(JSON.stringify(server.player.requests[0])).toContain(sent);
  // The list shows what was typed.
  expect((await shop.cli(["history", "--limit", "1"])).out.normalize("NFC")).toContain(
    words.join(" ").normalize("NFC").slice(0, 12),
  );
});

it.each([
  ["/both", "Say /project:both or /own:both"],
  ["/nobody", "There are: /both, /hand, /review"],
  ["/own:review", "there is no /review here"],
])("%s is refused before anything begins", async (goal, why) => {
  const done = await shop.cli(["run", goal]);
  expect([done.exit, done.err]).toEqual([2, expect.stringContaining(why)]);
  expect(server.player.requests).toHaveLength(0);
});

it("leaves a path at the beginning of a goal alone", async () => {
  const done = await shop.cli(["run", "/usr/lib λείπει, γιατί;"]);
  expect(done.exit).toBe(0);
  expect(await goalOfLast()).toBe("/usr/lib λείπει, γιατί;");
});
