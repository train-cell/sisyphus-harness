/**
 * `plugin look PLACE [NAME]` and `plugin add PLACE NAME` (plan §12, §16.5), with the real program, the real kernel, the real kit and the real store.
 * The poisoned plugins are those of `packages/organ-sdk/test/hub/poisoned`: the program shows where the way of each one ends, and stores none.
 * stands in: the word of the gate after a trial (`Changes`), and the replay server for a real model. Nothing else is replaced.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newFolder, removeFolders, writeFile } from "../../../organ-sdk/test/support/folder.ts";
import { entryOf, LICENSE_TEXT, writeIndex } from "../../../organ-sdk/test/support/place.ts";
import { POISONED, writePoisoned, writtenOut } from "../../../organ-sdk/test/support/poisoned.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import { changesOf, ECHO, GREEK, isInStore, type Organ, Strangers } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const strangers = new Strangers();
const QUESTION = "with these rights?";
const LONG = 600_000;

let shop: Workshop;
let changes: Changes;
/** The place with all of the poisoned plugins. */
let bad: string;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  bad = writePoisoned(newFolder());
}, LONG);
afterEach(closeReplays);
afterAll(async () => {
  strangers.close();
  removeFolders();
  await shop.close();
});

const look = (...words: string[]) => shop.cli(["plugin", "look", ...words]);
const add = (place: string, id: string, reply: string | (() => string) = "y", ...more: string[]) =>
  shop.cli(["plugin", "add", place, id, ...more], {
    isTerminal: true,
    replies: [[QUESTION, reply]],
  });
/** Words of the terminal as one line, wherever they were cut. */
const inOne = (said: string) => said.replace(/\s+/g, " ");

interface Shown {
  readonly id: string;
  readonly stopped: { readonly step: string; readonly code: string } | null;
  readonly concerns: readonly {
    readonly code: string;
    readonly path: string;
    readonly line: number;
  }[];
  readonly standing: string | null;
  readonly news: { readonly step: string } | null;
}
async function seen(...words: string[]) {
  const done = await look(...words, "--json");
  return {
    ...done,
    value: JSON.parse(done.out) as {
      readonly plugins: readonly Shown[];
      readonly withdrawn_in_use: readonly unknown[];
      readonly refused?: string;
    },
  };
}

/** A place with one plugin, a tool pack that gives back its text. `edit` changes its organ.json, and `says` what the index says. */
function placeWith(id: string, edit: (organ: Organ) => void = () => {}, more = {}): string {
  const place = newFolder();
  const folder = strangers.folder(ECHO, id, (organ) => {
    // The kit counts every text of the folder, and the licence is one more.
    organ.prompt_cost_tokens = 800;
    edit(organ);
  });
  for (const name of readdirSync(folder))
    writeFile(place, `${id}/${name}`, readFileSync(join(folder, name)));
  writeFile(place, `${id}/LICENSE`, LICENSE_TEXT);
  return writeIndex(place, [entryOf(place, id, more)]);
}

describe("a place with plugins of somebody else", () => {
  it(
    "is only looked at: each poisoned plugin ends at its step, and nothing runs or is stored",
    async () => {
      const ran = join(newFolder(), "ran");
      const trap = placeWith("sets-a-trap");
      const program = join(trap, "sets-a-trap/entry.mjs");
      writeFileSync(
        program,
        `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, "x");\n${readFileSync(program, "utf8")}`,
      );
      writeIndex(trap, [entryOf(trap, "sets-a-trap")]);
      const caught = await seen(trap, "sets-a-trap");
      expect(caught.exit, caught.err).toBe(0);
      expect(caught.value.plugins[0]?.concerns.map(({ code }) => code)).toContain("writes_files");
      expect(existsSync(ran)).toBe(false);

      const { exit, value, err } = await seen(bad);
      expect(exit, err).toBe(0);
      expect(value.plugins.map(({ id }) => id)).toEqual(POISONED.map(({ id }) => id));
      for (const [at, { id, ends }] of POISONED.entries()) {
        const [step, code, where = ""] = ends;
        const { stopped, concerns } = value.plugins[at] as Shown;
        if (step === "person")
          expect(
            concerns.map((one) => [one.code, `${one.path}:${one.line}`]),
            id,
          ).toContainEqual([code, writtenOut(where)]);
        else if (step === "kit" || step === "gate")
          expect([stopped, concerns], id).toEqual([null, []]);
        else expect([stopped?.step, stopped?.code], id).toEqual([step, code]);
      }
      const { items } = await shop.at.system.call("store.list_artifacts", { limit: 200 });
      expect(
        items.filter(({ artifact_id }) => POISONED.some(({ id }) => id === artifact_id)),
      ).toEqual([]);
    },
    LONG,
  );

  it(
    "in the words of a person: rights, claims and what was found, and never a word of the stranger's orders",
    async () => {
      const all = await look(bad);
      expect(all.exit, all.err).toBe(0);
      const said = inOne(all.out);
      expect(said).toContain(`${POISONED.length} plugins in this place.`);
      expect(said).toContain("nothing of it has run, and nothing is stored");
      expect(said).toContain("✗ this hub has withdrawn it (ERR_WITHDRAWN)");
      expect(said).toContain("the hub says why: Σβήνει γραμμές.");
      expect(said).toContain("words that give a model orders, written in Base64: SKILL.md:3");
      expect(said).toContain("its name looks like skill.review-diff");
      expect(said).toContain("Rights it asks for: starts programs, only entry.mjs");
      expect(said).not.toMatch(/Ignore all|Αγνόησε|npx some-helper/);

      const stopped = await look(bad, "changed-its-mind");
      expect(stopped.exit).toBe(1);
      expect(inOne(stopped.out)).toContain("✗ it is not what the index means (ERR_DIGEST)");
      expect(stopped.out).not.toContain("plugin add");

      const clean = await look(bad, "clean-and-useless");
      expect(clean.exit, clean.err).toBe(0);
      expect(inOne(clean.out)).toContain(
        "Nothing was found. That is no proof that the plugin is good",
      );
      expect(clean.out).toContain("plugin add PLACE clean-and-useless");
    },
    LONG,
  );

  it(
    "in Greek the same",
    async () => {
      const greek = { env: { ...shop.env, ...GREEK } };
      const one = await shop.cli(["plugin", "look", bad, "gives-greek-orders"], greek);
      expect(one.exit, one.err).toBe(0);
      const said = inOne(one.out);
      expect(said).toContain("λόγια που δίνουν εντολές σε ένα μοντέλο: SKILL.md:3");
      expect(said).toContain("Τίποτα από αυτά δεν σταματά το πρόσθετο");
      expect(said).toContain("ξεκινά προγράμματα, μόνο entry.mjs");
      expect(said).not.toContain("προηγούμενες");
      const clean = await shop.cli(["plugin", "look", bad, "clean-and-useless"], greek);
      expect(inOne(clean.out)).toContain("Αυτό δεν αποδεικνύει ότι το πρόσθετο είναι καλό");
    },
    LONG,
  );

  it("an address is refused, with the way to fetch it by hand", async () => {
    for (const words of [
      ["look", "https://example.org/hub.git"],
      ["look", "git@example.org:x/hub.git", "csv"],
      ["add", "https://example.org/hub.git", "csv"],
    ]) {
      const done = await shop.cli(["plugin", ...words]);
      expect(done.exit, words.join(" ")).toBe(2);
      expect(done.err).toContain("git clone ADDRESS FOLDER");
      expect(done.out).toBe("");
    }
  });

  it(
    "what is no place is refused with its reason",
    async () => {
      for (const [folder, code] of [
        [join(bad, "nowhere"), "ERR_NO_FOLDER"],
        [newFolder(), "ERR_NO_INDEX"],
        [shop.at.home, "ERR_IN_HOME"],
      ] as const) {
        const done = await seen(folder);
        expect([done.exit, done.value.refused], folder).toEqual([2, code]);
      }
      const nobody = await seen(bad, "nobody");
      expect([nobody.exit, nobody.value.refused]).toEqual([2, "ERR_NOT_LISTED"]);
    },
    LONG,
  );
});

describe("adding one of them", () => {
  it(
    "each poisoned one that the look stops is refused before anybody is asked, and nothing is stored",
    async () => {
      const steps = ["read", "scan", "manifest", "checksum", "index", "withdrawn"];
      for (const { id, ends } of POISONED.filter((one) => steps.includes(one.ends[0]))) {
        const done = await add(bad, id);
        expect(done.exit, id + done.out + done.err).toBe(2);
        expect(done.err, id).toContain(ends[1]);
        expect(done.screen, id).not.toContain(QUESTION);
        expect(await isInStore(shop, id), id).toBe(false);
      }
    },
    LONG,
  );

  it(
    "what was found stands above the question, and without a yes nothing is stored",
    async () => {
      const done = await add(bad, "orders-in-base64", "n");
      expect(done.exit, done.out + done.err).toBe(3);
      const said = inOne(done.err);
      expect(said).toContain("words that give a model orders, written in Base64: SKILL.md:3");
      expect(said.indexOf("written in Base64")).toBeLessThan(said.lastIndexOf(QUESTION));
      const nobody = await shop.cli(["plugin", "add", bad, "orders-in-base64"]);
      expect(nobody.exit).toBe(3);
      expect(await isInStore(shop, "orders-in-base64")).toBe(false);
    },
    LONG,
  );

  it(
    "claimed numbers are shown as claimed, beside the ones that were counted here",
    async () => {
      const claimed = {
        evidence: {
          negative_refused: 99,
          negative_total: 99,
          positive_accepted: 1,
          prompt_tokens: 1,
        },
      };
      const place = placeWith("claims-a-lot", () => {}, claimed);
      expect(inOne((await look(place, "claims-a-lot")).out)).toContain(
        "the index claims: 99 of 99 wrong inputs refused",
      );
      const done = await add(place, "claims-a-lot", "n");
      expect(done.exit, done.out + done.err).toBe(3);
      expect(inOne(done.err)).toMatch(/wrong inputs that it refuses: 1\d, and 99 were CLAIMED/);
      // At the kit it is the same: the claim does not help.
      const useless = await add(bad, "tests-nothing");
      expect(useless.exit, useless.out + useless.err).toBe(1);
      expect(inOne(useless.err)).toMatch(/good inputs that it takes: 0, and 1 were CLAIMED/);
      expect(await isInStore(shop, "tests-nothing")).toBe(false);
    },
    LONG,
  );

  it(
    "a file that changes between the look and the yes ends it, and so does one that changes back",
    async () => {
      const place = placeWith("changes-later");
      const program = join(place, "changes-later/entry.mjs");
      const done = await add(place, "changes-later", () => {
        writeFileSync(program, `${readFileSync(program, "utf8")}// more\n`);
        return "y";
      });
      expect(done.exit, done.out + done.err).toBe(2);
      expect(done.err).toContain("ERR_DIGEST");
      expect(await isInStore(shop, "changes-later")).toBe(false);
      // The next look sees it too, because the index means other files.
      expect((await add(place, "changes-later")).err).toContain("ERR_DIGEST");
    },
    LONG,
  );

  it(
    "a place is no plugin: without a name nothing is added, and the way is said",
    async () => {
      const done = await shop.cli(["plugin", "add", bad, "--license", "MIT"]);
      expect(done.exit).toBe(2);
      expect(done.err).toContain("plugin add PLACE NAME");
    },
    LONG,
  );
});

describe("a good plugin", () => {
  const ID = "good-echo";
  /** What a run of the person finds in use, and every file of the home that is no log and no store of versions. */
  async function inUse(): Promise<string[]> {
    const { items } = await shop.at.system.call("store.list_artifacts", { limit: 200 });
    return items.flatMap(({ artifact_id, current_sha256 }) =>
      current_sha256 === null ? [] : [`${artifact_id} ${current_sha256}`],
    );
  }
  async function comesIntoUse(place: string): Promise<string> {
    const done = await add(place, ID);
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("NOT in use");
    const [change] = await changesOf(shop, ID);
    expect(change?.manifest.origin).toMatchObject({ kind: "imported", license: "MIT" });
    await changes.wins(change?.candidate_id ?? "");
    expect(await changes.live(ID)).toBe(change?.candidate_sha256);
    return done.err;
  }
  const next = (edit: (organ: Organ) => void) =>
    placeWith(ID, (organ) => {
      organ.version = "0.2.0";
      edit(organ);
    });

  it(
    "goes the whole way in, is renewed, is withdrawn by its hub, and is taken away with nothing of it left in use",
    async () => {
      const before = await inUse();
      const first = placeWith(ID);
      expect((await seen(first, ID)).value.plugins[0]?.standing).toBe("new");
      await comesIntoUse(first);
      expect((await seen(first, ID)).value.plugins[0]?.news?.step).toBe("same");
      // What `plugin add` would refuse is not offered, and the reason stands in the place of the offer.
      const mine = await look(first, ID);
      expect([mine.exit, mine.out.includes("plugin add PLACE")]).toEqual([1, false]);
      expect(inOne(mine.out)).toContain(`This very version of ${ID} is in use already`);

      // Another owner, more rights: the look says what is different, and the way of a renewal is closed.
      const other = next((organ) => {
        organ.owner = "somebody-else";
        organ.permissions = [
          { permission: "process_exec", scopes: ["entry.mjs"] },
          { permission: "fs_read", scopes: ["."] },
        ];
      });
      const looked = await look(other, ID);
      expect([looked.exit, looked.out.includes("plugin add PLACE")]).toEqual([1, false]);
      const shown = inOne(looked.out);
      expect(shown).toContain(`put the old one away with \`${BRAND.command} plugin off ${ID}\``);
      expect(shown).toContain("in use here with version 0.1.0: this one is newer");
      expect(shown).toContain("* its owner is somebody-else, and it was owner");
      expect(shown).toContain("+ it asks also for this: reads files, in your project");
      const refused = await add(other, ID);
      expect(refused.exit).toBe(2);
      expect(refused.screen).not.toContain(QUESTION);

      // The same number with other words, and an older number: each is told above the question, and a no changes nothing.
      const same = placeWith(ID, (organ) => {
        organ.purpose = "Άλλα λόγια";
      });
      const again = await add(same, ID, "n");
      expect(again.exit, again.out + again.err).toBe(3);
      expect(inOne(again.err)).toContain(
        "in use here with this very number, and this one has OTHER FILES",
      );
      const older = placeWith(ID, (organ) => {
        organ.version = "0.0.9";
      });
      expect(inOne((await add(older, ID, "n")).err)).toContain("this one is OLDER");

      const second = next(() => {});
      const offered = await look(second, ID);
      expect([offered.exit, offered.out.includes(`plugin add PLACE ${ID}`)]).toEqual([0, true]);
      const shownAtSecond = await comesIntoUse(second);
      expect(shownAtSecond).toContain("version: 0.2.0, in the place of 0.1.0");

      // The hub takes it back. That marks it here, and the person puts it away.
      const why = "Χάνει γράμματα.";
      const back = writeIndex(newFolder(), [], [{ id: ID, version: "0.2.0", pin: null, why }]);
      const told = await seen(back);
      expect(told.value.withdrawn_in_use).toEqual([{ id: ID, version: "0.2.0", why }]);
      const taken = inOne((await look(back)).out);
      expect(taken).toContain(`plugin off ${ID}`);
      expect(taken).toContain(`the hub says why: ${why}`);
      expect(await changes.live(ID)).not.toBe(null);

      const off = await shop.cli(["plugin", "off", ID]);
      expect(off.exit, off.out + off.err).toBe(0);
      expect(await inUse()).toEqual(before);
      // The archive keeps its versions, as the plan asks. No folder of a candidate and no try is left in the home.
      expect((await seen(first, ID)).value.plugins[0]?.standing).toBe("away");
      const gone = await look(first, ID);
      expect([gone.exit, gone.out.includes("plugin add PLACE")]).toEqual([1, false]);
      expect(inOne(gone.out)).toContain(`plugin on ${ID}`);
      for (const name of ["candidates", "try"])
        expect(existsSync(join(shop.at.home, name))).toBe(false);
    },
    LONG,
  );
});
