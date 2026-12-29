/**
 * `skills archive` and `skills restore` (plan §9.3): a person puts a skill away and brings it back with the same bytes. The kernel, its store, the
 * memory program and the files are the real ones.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manifestOf, stage } from "../../runtime/src/learning/candidate.ts";
import { promoted, switches } from "../../runtime/test/learning/kernel-support.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

const BUILT_IN = "skill.slow-command";
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  const mine = join(shop.at.home, "skills", "mine");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "SKILL.md"), "---\nname: mine\ndescription: My own.\n---\nText.\n");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** A skill of the store, live as the gate makes it. Gives its folder. */
async function installed(artifact_id: string, texts: Record<string, string>): Promise<string> {
  const files = new Map(Object.entries(texts).map(([name, all]) => [name, Buffer.from(all)]));
  const skill = { artifact_id, kind: "skill", version: "1.0.0", files, live: null } as const;
  const [{ home, system }, reference] = [shop.at, "session://s/0"];
  await switches(shop.at, true);
  await stage(system, home, skill, reference, new AbortController().signal);
  await promoted(shop.at, artifact_id, manifestOf(skill, reference, "ring_2a").sha256);
  return join(home, "store", "artifacts", artifact_id, "live");
}

const bytesOf = (folder: string) =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => statSync(join(folder, name)).isFile())
      .toSorted()
      .map((name) => {
        const place = join(folder, name);
        return [name, [readFileSync(place).toString("hex"), statSync(place).mode]];
      }),
  );

const listed = async () =>
  (await shop.cli(["skills", "--json"])).json() as {
    skills: { skill: string; name: string }[];
    away: string[];
  };

describe("skills archive and skills restore", () => {
  it("puts one away in the name of the person, names it as away, and brings it back", async () => {
    const away = await shop.cli(["skills", "archive", "slow-command"]);
    expect(away.exit, flat(away)).toBe(0);
    expect(away.out).toMatch(/slow-command is put away.*skills restore slow-command/s);
    const now = await listed();
    expect([now.away, now.skills.some(({ skill }) => skill === BUILT_IN)]).toEqual([
      [BUILT_IN],
      false,
    ]);
    const shown = await shop.cli(["skills"], { columns: 40 });
    expect(shown.out).toContain(`Put away: ${BUILT_IN}`);
    expect(shown.out).toContain("skills restore slow-command");
    for (const line of shown.out.split("\n")) expect([...line].length, line).toBeLessThan(41);
    // No task gets it, also not by its name, and whoever wants to lock it hears why not.
    const locked = await shop.cli(["skills", "lock", "slow-command"]);
    expect([locked.exit, flat(locked)]).toEqual([2, expect.stringContaining("was put away")]);

    const back = await shop.cli(["skills", "restore", BUILT_IN, "--json"]);
    expect([back.exit, back.json()]).toEqual([0, { skill: BUILT_IN, is_away: false }]);
    expect((await listed()).away).toEqual([]);
  });

  it("does it with every byte of one that was installed", async () => {
    const name = "skill.poems";
    const files = {
      "SKILL.md": "---\nname: poems\ndescription: Greek poems.\n---\n# Ποιήματα\r\n",
      "references/λίστα.md": "α\n",
    };
    const live = await installed(name, files);
    writeFileSync(join(live, "by-hand.txt"), "δικό μου");
    const before = bytesOf(live);
    expect(Object.keys(before)).toHaveLength(3);
    expect((await shop.cli(["skills", "archive", "poems"])).exit).toBe(0);
    expect(existsSync(live)).toBe(false);
    expect((await shop.cli(["skills", "restore", "poems"])).exit).toBe(0);
    expect(bytesOf(live)).toEqual(before);
  });

  it("refuses a name that is not away, a locked skill and the files of the person", async () => {
    const none = await shop.cli(["skills", "restore", "slow-comand"]);
    expect([none.exit, flat(none)]).toEqual([2, expect.stringContaining("is put away")]);
    await shop.cli(["skills", "lock", "slow-command"]);
    const locked = await shop.cli(["skills", "archive", "slow-command"]);
    expect([locked.exit, flat(locked)]).toEqual([2, expect.stringContaining("pinned")]);
    await shop.cli(["skills", "unlock", "slow-command"]);
    const own = await shop.cli(["skills", "archive", "mine"]);
    expect([own.exit, flat(own)]).toEqual([2, expect.stringContaining("file of your own")]);
    expect((await listed()).away).toEqual([]);
  });

  it("says it in Greek too", async () => {
    const env = { ...shop.env, LANG: "el_GR.UTF-8" };
    const away = await shop.cli(["skills", "archive", "slow-command"], { env, columns: 40 });
    expect(flat(away)).toContain("Το slow-command μπήκε στην άκρη");
    const back = await shop.cli(["skills", "restore", "slow-command"], { env });
    expect(back.out).toContain("Το slow-command γύρισε όπως ήταν.");
  });
});
