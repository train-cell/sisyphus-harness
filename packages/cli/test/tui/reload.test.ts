/** `/reload` (plan §7.7): settings, keys and own commands are read anew without leaving. The first test is the real program in a real terminal. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { reloadedText } from "../../src/tui/reload.ts";
import { Thinking } from "../support/two-models.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 60_000 });
let shop: Workshop;
const open: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(() => rmSync(join(shop.at.home, "config", "terminal.json"), { force: true }));
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  await closeReplays();
});
afterAll(() => shop.close());

const settings = (file: unknown) =>
  writeFileSync(join(shop.at.home, "config", "terminal.json"), JSON.stringify(file));
function own(name: string, about: string): void {
  mkdirSync(shop.inProject(".claude/commands"), { recursive: true });
  writeFileSync(
    shop.inProject(`.claude/commands/${name}.md`),
    `---\ndescription: ${about}\n---\nΚάνε το.\n`,
  );
}
function started(): Terminal {
  const at = new Terminal(shop, { columns: 100, rows: 40 });
  open.push(() => at.close());
  return at;
}
async function desk(): Promise<Opened> {
  const at = new Opened(shop);
  open.push(async () => {
    await at.desk.close(5_000);
    await at.kernel.close();
  });
  await at.desk.open();
  return at;
}
const inOne = (all: string) => all.replace(/\s+/g, " ");

describe("/reload in the terminal", () => {
  it("lets the keys and the line of the file count at once, and says what counts later", async () => {
    await shop.scene([says(text("Ναι."))]);
    const at = started();
    await at.sees("no run yet");
    settings({ keys: { leave: "ctrl+x" }, line: ["model"], mouse: false, title: false });
    at.type("/reload", KEY.enter);
    await at.sees("keys.leave: Ctrl-D → Ctrl-X");
    await at.sees("mouse: true → false (from the next start");
    at.type("/keys", KEY.enter);
    await at.sees("Ctrl-X");
    // The old key does nothing now, and the new one leaves.
    at.type("\u0004");
    at.type("/reload", KEY.enter);
    await at.sees("nothing is another one than before");
    at.type("\u0018");
    expect((await at.ended).code).toBe(0);
  });

  it("keeps what counted before when the file is wrong, and says why", async () => {
    await shop.scene([says(text("Ναι."))]);
    const at = started();
    await at.sees("no run yet");
    settings({ keys: { leave: "ctrl+c" } });
    at.type("/reload", KEY.enter);
    await at.sees("cannot be the key for leave");
    at.type("\u0004");
    expect((await at.ended).code).toBe(0);
  });
});

describe("/reload", () => {
  it("names the commands that are new, gone or another one, and the model of the next task", async () => {
    await shop.scene([says(text("Ναι."))]);
    own("old", "one");
    own("kept", "one");
    const at = await desk();
    await at.desk.completions();
    await at.desk.submit("/reload");
    expect(at.lines.at(-1)).toContain("nothing is another one");
    rmSync(shop.inProject(".claude/commands/old.md"));
    own("kept", "two");
    own("fresh", "one\u202e");
    shop.models({ default: null, providers: [] });
    await at.desk.submit("/reload");
    const said = inOne(at.lines.at(-1) ?? "");
    expect(said).toContain("new: /project:fresh");
    expect(said).toContain("gone: /project:old");
    expect(said).toContain("changed: /project:kept");
    expect(said).toContain("model of the next task: replay/replay-model → none");
  });

  it("speaks Greek to who reads Greek", () => {
    const later = { name: "mouse", before: "true", now: "false", isLater: true };
    const said = reloadedText(
      {
        ...{ settings: [later], texts: { before: [], now: [] }, isWorking: true },
        model: { before: null, now: null },
      },
      "el",
    );
    expect(said).toContain("mouse: true → false (από το επόμενο ξεκίνημα");
    expect(said).toContain("η δουλειά που τρέχει κρατά");
  });

  it("says that a task that works keeps what it began with, and changes nothing of it", async () => {
    const model = new Thinking();
    const server = await shop.scene([says(text("Ναι.", 1))], { sleep: model.sleep });
    const at = await desk();
    const works = at.desk.submit("Σκέψου");
    await until(() => server.player.requests.length === 1);
    await at.desk.submit("/reload");
    expect(at.lines.at(-1)).toContain("the task that works keeps");
    model.goOn();
    await works;
    expect(at.lines).toContain("text: Ναι.");
  });
});
