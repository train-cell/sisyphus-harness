/**
 * A part that is in use by the record and whose files in the store are gone (plan §10.4, Appendix J4, H12). A task goes on without it, so whoever
 * looks hears of it and of what brings it back. The kernel, the store and the change are real; the model is played.
 */
import { execFileSync } from "node:child_process";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, CORE, RULE, ruleOf } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const inOne = (all: string) => all.replace(/\s+/g, " ");
const folder = () => join(shop.at.home, "store", "artifacts", RULE);
interface Check {
  readonly id: string;
  readonly key: string;
  readonly state: string;
  readonly says: string;
  readonly next?: string;
}
async function ownParts(): Promise<Check | undefined> {
  const said = await shop.cli(["doctor", "--no-servers", "--json"]);
  return (said.json() as { checks: Check[] }).checks.find(({ id }) => id === "own_parts");
}
/** One task: what the person read beside it, and what the model was given. */
async function task(env = shop.env): Promise<{ told: string; asked: string }> {
  const model = await shop.scene([says(text("Ναι."))]);
  const said = await shop.cli(["run", "Πες ναι"], { env });
  expect(said.exit, said.err).toBe(0);
  return { told: inOne(said.err), asked: JSON.stringify(model.player.requests) };
}
const GONE = "is in use, and its files in the store are gone";

it("is told by every look and once by a task, and the named undo ends it", async () => {
  await changes.taught("lesson-first", RULE, ruleOf("Γράφε σύντομα"));
  await changes.taught("lesson-later", RULE, ruleOf("Γράφε σύντομα", "Μέτρα δύο φορές"));
  expect((await ownParts())?.key).toBe("own_parts.in_order");
  expect((await task()).told).not.toContain(RULE);
  rmSync(folder(), { recursive: true, force: true });

  const found = await ownParts();
  expect(found).toMatchObject({ key: "own_parts.missing", state: "limited" });
  expect(found?.says).toContain(`${RULE} ${GONE}`);
  // The first of the two: a later one would go back to a version that is gone too.
  expect(found?.next).toContain(`${BRAND.command} undo lesson-first`);
  const plugins = await shop.cli(["plugins"]);
  expect(inOne(plugins.out)).toContain(`${RULE} ${GONE}`);
  expect(inOne(plugins.out)).toContain(`${BRAND.command} undo lesson-first`);
  expect(plugins.out).not.toContain("nothing has been learned yet");
  const good = await shop.cli(["restore", "--last-good"]);
  expect(good.exit, good.out).toBe(7);
  expect(inOne(good.out)).toContain(`${RULE} ${GONE}`);
  expect(good.out).not.toContain("Everything is as in");
  const { told } = await task();
  expect(told.split(GONE)).toHaveLength(2);
  expect((await task({ ...shop.env, LANG: "el_GR.UTF-8" })).told).toContain(
    "τα αρχεία του στην αποθήκη έχουν χαθεί",
  );

  expect((await shop.cli(["undo", "lesson-first", "--yes"])).exit).toBe(0);
  expect((await ownParts())?.key).toBe("own_parts.in_order");
  expect((await shop.cli(["plugins"])).out).toContain("nothing has been learned yet");
  const again = await shop.cli(["restore", "--last-good"]);
  expect([again.exit, again.out]).toEqual([0, expect.stringContaining("Everything is as in")]);
  expect((await task()).told).not.toContain(RULE);
});

it("comes back from the version that the store has kept, by the command that is named", async () => {
  await changes.taught("lesson-kept", RULE, ruleOf("Μίλα απλά"));
  expect((await task()).asked).toContain("Μίλα απλά");
  renameSync(join(folder(), "live"), join(shop.at.home, "gone-live"));
  const without = await task();
  expect(without.asked).not.toContain("Μίλα απλά");
  expect(without.told).toContain(GONE);
  expect((await shop.cli(["restore", "--last-good", "--yes"])).exit).toBe(7);

  const { out } = await shop.cli(["doctor", "--no-servers"], { columns: 600 });
  const command = out.split("\n").find((line) => line.includes("cp -Rp"));
  // Also in a shell that gives others no right to a new file.
  execFileSync("/bin/sh", ["-c", `umask 077; ${command?.replace(/^ *→ /, "") ?? "false"}`]);
  expect((await ownParts())?.key).toBe("own_parts.in_order");
  expect(await shop.at.system.call("store.check_drift", { artifact_id: RULE })).toMatchObject({
    drifted: false,
  });
  expect((await task()).asked).toContain("Μίλα απλά");
  // The kernel still moves it as any other part.
  expect((await shop.cli(["undo", "lesson-kept", "--yes"])).exit).toBe(0);
});

it("is not one that the person has turned off, or that went with a way back", async () => {
  await changes.taught("lesson-off", RULE, ruleOf("Μέτρα πρώτα"));
  const off = await shop.cli(["plugin", "off", RULE]);
  expect(off.exit, off.err).toBe(0);
  // A task that is at work keeps the words that it was given, so it is not true that nothing uses it.
  expect(off.out).toMatch(/no new task is given it.*stay until it ends/su);
  expect(off.out).not.toContain("nothing uses it");
  expect((await ownParts())?.key).toBe("own_parts.in_order");
  expect((await task()).told).not.toContain(RULE);
  expect((await shop.cli(["plugin", "on", RULE])).exit).toBe(0);
  expect((await shop.cli(["restore", "--last-good", "--yes"])).exit).toBe(0);
  expect(await changes.live(RULE)).toBeNull();
  expect((await ownParts())?.key).toBe("own_parts.in_order");
});

it("is told once also when several agents share the task, and so is a wrong file of the language servers", async () => {
  await changes.taught("lesson-shared", RULE, ruleOf("Γράφε καθαρά"));
  renameSync(join(folder(), "live"), join(shop.at.home, "gone-shared"));
  const file = join(shop.at.home, "config", "code.json");
  writeFileSync(file, "{}", { mode: 0o600 });
  expect((await shop.cli(["flags", "set", "orchestration.parallel", "on"])).exit).toBe(0);
  await shop.scene([says(text("Έγινε.")), says(text("Έγινε."))]);
  const parts = ["--part", "one: ένα", "--part", "two: δύο"];
  const { err } = await shop.cli(["run", "Δύο φάκελοι", "-m", "accept-edits", ...parts]);
  expect(inOne(err).split(GONE), err).toHaveLength(2);
  expect(inOne(err).split("config/code.json does not count"), err).toHaveLength(2);
  rmSync(file);
  expect((await shop.cli(["flags", "set", "orchestration.parallel", "off"])).exit).toBe(0);
  expect((await shop.cli(["undo", "lesson-shared", "--yes", "--force-overwrite-drift"])).exit).toBe(
    0,
  );
});

it("is not a change of the program's own code, which is in use in the code", async () => {
  await changes.propose("cand-core", RULE, ruleOf("a line of the core"), "case-core", CORE);
  // stands in: the merge of the person, which needs a checkout of the program
  changes.damage(
    "cand-core",
    "UPDATE evolution_candidates SET status = 'promoted' WHERE candidate_id = ?",
  );
  expect((await ownParts())?.key).toBe("own_parts.in_order");
});
