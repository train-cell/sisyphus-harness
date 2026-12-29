/**
 * The person's own file of rules is wrong (plan §6.2, H12). The kernel refuses every call then, so a task could do nothing and still said that it had
 * succeeded. Now the person hears it before anything is sent, and a file that breaks while a task works ends that task. The program, the
 * kernel and the file are the real ones, and the model is played.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  rmSync(own(), { recursive: true, force: true });
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const own = () => join(shop.at.home, "config", "rules.toml");
const breakIt = () => writeFileSync(own(), "version = 1\n[[command]\n", { mode: 0o600 });
const inOne = (all: string) => all.replace(/\s+/g, " ");
const reads = (more: object = {}) =>
  calls({ ...call("r", "read"), ...more }, args({ path: "a.txt" }));

describe("a file of rules that the kernel does not take", () => {
  it("is said before anything is sent, with the place, the reason and the way out, and the run goes on when it is right again", async () => {
    const model = await shop.scene([reads(), says(text("Έγινε."))]);
    breakIt();
    const refused = await shop.cli(["run", "Διάβασε το a.txt"]);
    const said = inOne(refused.err);
    expect(refused.exit, said).toBe(2);
    expect(said).toContain("your own file of rules is wrong");
    expect(said).toContain("home/config/rules.toml");
    expect(said).toContain("the rule file cannot be read");
    expect(said).toContain("rules` says that it is right, or move it away");
    expect(refused.out + refused.err).not.toContain("succeeded");
    expect(model.player.requests).toEqual([]);

    rmSync(own());
    const id = /resume (\S+?)\./u.exec(said)?.[1] ?? "";
    const done = await shop.cli(["resume", id]);
    expect(done.exit, done.err).toBe(0);
    expect(done.out).toContain("Έγινε.");
  });

  it("is a reason for a program too, and leaves no run behind that nobody works on in the background", async () => {
    await shop.scene([reads(), says(text("Έγινε."))]);
    breakIt();
    const refused = await shop.cli(["run", "--json", "Διάβασε το"]);
    expect(refused.exit).toBe(2);
    expect(refused.out + refused.err).toContain("ERR_RULES_");
    const away = await shop.cli(["run", "--detach", "Διάβασε το"]);
    expect(away.exit).not.toBe(0);
    expect(inOne(away.err)).toContain("your own file of rules is wrong");
    expect(inOne(away.err)).toContain("The run is cancelled");
  });

  it("is said once before several agents share a task, and none of them begins", async () => {
    const model = await shop.scene([says(text("Έγινε.")), says(text("Έγινε."))]);
    expect((await shop.cli(["flags", "set", "orchestration.parallel", "on"])).exit).toBe(0);
    breakIt();
    const parts = ["--part", "one: ένα", "--part", "two: δύο"];
    const refused = await shop.cli(["run", "Δύο φάκελοι", "-m", "accept-edits", ...parts]);
    expect(refused.exit, refused.screen).toBe(2);
    expect(inOne(refused.err)).toContain("your own file of rules is wrong");
    expect(model.player.requests).toEqual([]);
    const { runs } = await shop.at.system.call("run.list", { limit: 50 });
    expect(runs.filter(({ parent_run_id }) => parent_run_id !== null)).toEqual([]);
  });

  it("is said in the terminal too, and nothing is answered", async () => {
    const model = await shop.scene([says(text("Έγινε."))]);
    const at = new Opened(shop, {});
    open.push(at);
    await at.desk.open(undefined);
    breakIt();
    await at.desk.submit("Διάβασε το");
    expect(inOne(at.lines.join("\n"))).toContain("home/config/rules.toml");
    expect(at.lines.join("\n")).not.toContain("receipt: succeeded");
    expect(model.player.requests).toEqual([]);
  });

  it("ends a run in which it breaks, as failed, and says what to do", async () => {
    const model = await shop.scene([reads({ delay_ms: 1 }), says(text("Όλα καλά."))], {
      sleep: async () => breakIt(),
    });
    const ended = await shop.cli(["run", "Διάβασε το a.txt"]);
    expect(ended.exit, ended.screen).toBe(2);
    expect(ended.out + ended.err).not.toContain("✓ succeeded");
    expect(inOne(ended.out + ended.err)).toContain("config/rules.toml, is wrong");
    expect(model.player.requests).toHaveLength(1);
  });
});

describe("a folder in the place of the file", () => {
  it("is called a folder by everything that reads the file", async () => {
    await shop.scene([says(text("Έγινε."))]);
    mkdirSync(own());
    const folder = "a folder stands in the place of the file";
    for (const [words, exit] of [
      [["rules"], 1],
      [["rules", "check"], 1],
      [["rules", "check", "."], 1],
      [["rules", "allow", "make docs"], 2],
      [["run", "Διάβασε το"], 2],
    ] as const) {
      const said = await shop.cli([...words]);
      const all = inOne(said.out + said.err);
      expect(all, words.join(" ")).toContain(folder);
      expect(all).not.toMatch(/EISDIR|ENOTSUP|illegal operation/u);
      expect(said.exit, all).toBe(exit);
    }
  });
});
