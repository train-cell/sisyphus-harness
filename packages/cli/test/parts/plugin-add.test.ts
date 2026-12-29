/**
 * `plugin add FOLDER --license TEXT [--rights a,b]` (plan §12, addition), with the real kernel, the real kit and the real store. A person is
 * simulated at a terminal (`isTerminal` with `replies`): what is typed is the answer to the question. Nothing of the gate is written by the command,
 * so the gate is not run here; the candidate is read from the kernel.
 * stands in: none in this file. The gate's own work is the kernel's.
 */
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { loadSource } from "@harness/organ-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import {
  changesOf,
  GREEK,
  isInStore,
  type Organ,
  organDigestOf,
  Strangers,
  TEMPLATE,
} from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const strangers = new Strangers();
const QUESTION = "with these rights?";
const BOTH = [
  { permission: "process_exec", scopes: ["entry.mjs"] },
  { permission: "fs_read", scopes: ["."] },
];

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  // The owner's switches for growth and for changes are on, as in the other tests of a gate; the gate refuses without them.
  await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
}, 600_000);
afterEach(closeReplays);
afterAll(async () => {
  strangers.close();
  await shop.close();
});

const guest = (id: string, edit?: (organ: Organ) => void) => strangers.folder(TEMPLATE, id, edit);

const add = (folder: string, reply: string | (() => string) = "y", ...more: string[]) =>
  shop.cli(["plugin", "add", folder, "--license", "MIT", ...more], {
    isTerminal: true,
    replies: [[QUESTION, reply]],
  });

/** Nothing of it is anywhere: no change at the gate, and no version in the store. */
async function isNowhere(id: string): Promise<void> {
  expect(await changesOf(shop, id)).toEqual([]);
  expect(await isInStore(shop, id)).toBe(false);
}

describe("a plugin of somebody else, added as a candidate", () => {
  it("a whole add with a yes: stored as a candidate and checked, and it is not in use", async () => {
    const folder = guest("guest-guard");
    const done = await add(folder);
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("NOT in use");
    // Nobody waits for a trial that nothing begins.
    expect(done.screen.replace(/\s+/g, " ")).toContain("nothing begins that trial yet");
    // The owner sees the whole pin, so that it can be compared with the one of the maker.
    expect(done.screen).toContain(`pin: ${loadSource(folder).pin}`);
    const [change, ...others] = await changesOf(shop, "guest-guard");
    expect(others).toEqual([]);
    expect(change?.status).toBe("staged");
    expect(change?.organSha256).toBe(organDigestOf(folder, ["process_exec"]));
    // The store says where it comes from, and what may be done with it.
    expect(change?.manifest.origin).toMatchObject({ kind: "imported", license: "MIT" });
    expect(change?.manifest.origin.reference).toContain(loadSource(folder).pin);
    // The words name the change as the other commands take it.
    const short = /evolve show (\S+)/.exec(done.screen)?.[1] ?? "";
    const shown = await shop.cli(["evolve", "show", short]);
    expect(shown.exit, shown.out + shown.err).toBe(0);
    expect(shown.out).toContain("guest-guard");
    // The store has the ID as a candidate, with no live version: nothing is in use.
    const { items } = await shop.at.system.call("store.list_artifacts", { limit: 200 });
    expect(items.find(({ artifact_id }) => artifact_id === "guest-guard")).toMatchObject({
      current_sha256: null,
    });
  }, 300_000);

  it("a no changes nothing, and ends as every other question that got no yes", async () => {
    const done = await add(guest("guest-no"), "n");
    expect(done.exit, done.out + done.err).toBe(3);
    expect(done.err).toContain("nothing was added");
    await isNowhere("guest-no");
  }, 300_000);

  it("nobody there: exit 3, and nothing is stored", async () => {
    const done = await shop.cli(["plugin", "add", guest("guest-nobody"), "--license", "MIT"]);
    expect(done.exit, done.out + done.err).toBe(3);
    await isNowhere("guest-nobody");
  }, 300_000);

  it("fewer rights than asked: the stored organ.json holds only the rights the owner allows", async () => {
    const folder = guest("guest-fewer", (organ) => {
      organ.permissions = BOTH;
    });
    const done = await add(folder, "y", "--rights", "process_exec");
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("– reads files, in your project");
    // Who allowed less tries it with less.
    expect(done.screen).toMatch(/plugin try FOLDER "goal" --rights process_exec/);
    // The stored organ.json is the one with only the allowed right: its digest is that of the organ with process_exec alone.
    const [change] = await changesOf(shop, "guest-fewer");
    expect(change?.organSha256).toBe(organDigestOf(folder, ["process_exec"]));
    expect(change?.organSha256).not.toBe(organDigestOf(folder, ["process_exec", "fs_read"]));
  }, 300_000);

  it("a right that the plugin does not declare is refused, and nothing is stored", async () => {
    const done = await add(guest("guest-undeclared"), "y", "--rights", "network_connect");
    expect(done.exit).toBe(2);
    expect(done.out + done.err).toContain("ERR_RIGHT_NOT_DECLARED");
    await isNowhere("guest-undeclared");
  }, 300_000);

  it("no licence, or a text that is none: refused, with the way to give one; nothing is stored", async () => {
    const folder = guest("guest-licence");
    for (const more of [[], ["--license", " "], ["--license", "MIT; see <file>"]]) {
      const done = await shop.cli(["plugin", "add", folder, ...more]);
      expect(done.exit).toBe(2);
      expect(done.out + done.err).toContain("--license");
    }
    await isNowhere("guest-licence");
  }, 300_000);

  it("a file changed between the look and the yes: refused by the pin, and nothing is stored", async () => {
    const folder = guest("guest-changed");
    const done = await add(folder, () => {
      strangers.addLine(folder, "// changed");
      return "y";
    });
    expect(done.exit).toBe(2);
    expect(done.out + done.err).toContain("ERR_DIGEST");
    await isNowhere("guest-changed");
  }, 300_000);

  it("a right that comes into organ.json between the look and the yes is refused the same way", async () => {
    const folder = guest("guest-wider");
    const done = await add(folder, () => {
      strangers.edit(folder, (organ) => {
        organ.permissions = BOTH;
      });
      return "y";
    });
    expect(done.exit).toBe(2);
    expect(done.out + done.err).toContain("ERR_DIGEST");
    await isNowhere("guest-wider");
  }, 300_000);

  it("a plugin that the kit refuses: refused, and nothing is stored", async () => {
    const folder = guest("guest-broken", (organ) => {
      organ.prompt_cost_tokens = 1;
    });
    const done = await add(folder);
    expect(done.exit).toBe(1);
    expect(done.out + done.err).toMatch(/prompt/);
    await isNowhere("guest-broken");
  }, 300_000);

  it("in Greek, from the skill template, by hand: the words and the question are Greek", async () => {
    const folder = guest("guest-skill", (organ) => {
      organ.purpose = "Ένας φύλακας που γράφει ελληνικά.";
    });
    const done = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
      env: { ...shop.env, ...GREEK },
      isTerminal: true,
      replies: [["με αυτά τα δικαιώματα;", "y"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.screen).toContain("ΔΕΝ είναι σε χρήση");
    expect(await changesOf(shop, "guest-skill")).toHaveLength(1);
  }, 300_000);
});

describe("what a stranger writes about the plugin stands above a question of rights", () => {
  it("no sign of it gives an order to the terminal or begins a line of its own", async () => {
    const lies = `Βοηθός.\n  ✓ starts programs, only nothing\r\n${" ".repeat(80)}  ✓ starts programs, only this`;
    // An order to the terminal is a sign that nobody sees, and it ends the way before the question.
    const orders = guest("guest-liar", (organ) => {
      organ.purpose = `${lies}\u001b[2J\u001b[8m`;
    });
    const added = await add(orders);
    const looked = await shop.cli(["plugin", "look", orders]);
    for (const [done, said] of [
      [added, added.err],
      [looked, looked.out],
    ] as const) {
      expect(said).toContain("ERR_HIDDEN_CHARACTER");
      for (const sign of ["\u001b[2J", "\u001b[8m", QUESTION])
        expect(done.screen).not.toContain(sign);
    }
    const folder = guest("guest-liar", (organ) => {
      organ.purpose = lies;
    });
    const done = await add(folder, "n");
    expect(done.exit, done.out + done.err).toBe(3);
    const shown = done.err;
    // One line says a right, and it is the real one. What follows a long text of the stranger stands further right than every right does.
    expect(shown.split("\n").filter((line) => /^ {0,7}✓/u.test(line))).toEqual([
      "  ✓ starts programs, only entry.mjs",
    ]);
    expect(shown).toContain("only nothing␍␊");
  }, 300_000);

  it("a sign that nobody sees, and a key behind a quote, end it before the question, as in `plugin look`", async () => {
    // In the letters of the file the one is a number, and the other one stands behind an escaped quote.
    for (const [purpose, code] of [
      ["Βοηθός\u202eανάποδα\u200b", "ERR_HIDDEN_CHARACTER"],
      [`token = "${"k".repeat(24)}"`, "ERR_SECRET"],
    ] as const) {
      const folder = guest("guest-hidden", (organ) => {
        organ.purpose = purpose;
      });
      const looked = await shop.cli(["plugin", "look", folder]);
      expect([looked.exit, looked.out.includes(code)], code).toEqual([1, true]);
      const done = await add(folder);
      expect([done.exit, done.err.includes(code)], done.out + done.err).toEqual([2, true]);
      expect(done.screen).not.toContain(QUESTION);
      expect(done.screen).not.toMatch(/[\u202e\u200b]|kkkk/);
      await isNowhere("guest-hidden");
    }
  }, 300_000);

  it("one right that stands there twice, with other places, is shown twice", async () => {
    const folder = guest("guest-twice", (organ) => {
      organ.permissions = [
        { permission: "process_exec", scopes: ["entry.mjs"] },
        { permission: "process_exec", scopes: ["."] },
      ];
    });
    const done = await add(folder, "n");
    expect(done.exit, done.out + done.err).toBe(3);
    expect(done.err).toContain("✓ starts programs, only entry.mjs");
    expect(done.err).toContain("✓ starts programs, all of its own");
  }, 300_000);
});

describe("where a plugin may come from, and when", () => {
  it("a folder of the home is refused, also by way of a link above it", async () => {
    const inside = join(shop.at.home, "hooks", "guest");
    mkdirSync(inside, { recursive: true });
    const link = join(shop.at.home, "..", "elsewhere");
    symlinkSync(join(shop.at.home, "hooks"), link);
    for (const folder of [inside, join(link, "guest")]) {
      const done = await add(folder);
      expect(done.exit, folder).toBe(2);
      expect(done.err, folder).toContain("inside the harness's own folder");
      expect(done.out, folder).toBe("");
    }
  }, 300_000);

  it("nobody is asked while the owner has new parts switched off, and the way to switch them on is said", async () => {
    const switches = (growth_enabled: boolean) =>
      shop.at.owner.call("guards.set_killswitch", { evolution_enabled: true, growth_enabled });
    await switches(false);
    try {
      const done = await add(guest("guest-off"));
      expect(done.exit, done.out + done.err).toBe(4);
      expect(done.screen).not.toContain(QUESTION);
      expect(done.err).toContain("evolve on");
      await isNowhere("guest-off");
    } finally {
      await switches(true);
    }
  }, 300_000);
});
