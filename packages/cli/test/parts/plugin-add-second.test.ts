/**
 * A second version of a plugin of somebody else (plan §12, addition): what comes in the place of the version in use, and what does not and is
 * said before anybody is asked. With the real kernel, store and kit, and a real run that calls the tool of the version that is in use.
 * stands in: the word of the gate after a trial (`Changes.decide`), and the replay server for a real model. Nothing else is replaced.
 */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSource } from "@harness/organ-sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import {
  candidatesOf,
  changesOf,
  ECHO,
  type Organ,
  Strangers,
  TEMPLATE,
} from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const strangers = new Strangers();
const QUESTION = "with these rights?";
const PACK = "guest-echo";
const TOOL = `organ__${PACK}__echo`;
const LONG = 600_000;

let shop: Workshop;
let changes: Changes;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  for (const flag of ["tools.deferral", "tools.grown"]) {
    const on = await shop.cli(["flags", "set", flag, "on"]);
    expect(on.exit, on.out + on.err).toBe(0);
  }
  await comesIntoUse(PACK, first());
}, LONG);
afterEach(closeReplays);
afterAll(async () => {
  strangers.close();
  await shop.close();
});

const add = (folder: string, reply = "y", ...more: string[]) =>
  shop.cli(["plugin", "add", folder, "--license", "MIT", ...more], {
    isTerminal: true,
    replies: [[QUESTION, reply]],
  });

/** Added with a yes, accepted at the gate, said yes to again, and watched, until it is in use. Gives what the person was shown. */
async function comesIntoUse(id: string, folder: string): Promise<string> {
  const done = await add(folder);
  expect(done.exit, done.out + done.err).toBe(0);
  const [change] = await changesOf(shop, id);
  await changes.wins(change?.candidate_id ?? "");
  expect(await changes.live(id)).toBe(change?.candidate_sha256);
  return done.err;
}

const first = (id = PACK) => strangers.folder(ECHO, id);
/** The next version: another number, another purpose and another program. `edit` can change more. */
function second(edit: (organ: Organ) => void = () => {}, id = PACK): string {
  const folder = strangers.folder(ECHO, id, (organ) => {
    organ.version = "0.2.0";
    organ.purpose = "Το ίδιο εργαλείο, διορθωμένο (the same tool, put right)";
    edit(organ);
  });
  const place = join(folder, "entry.mjs");
  const program = readFileSync(place, "utf8").replace("const VERSION = 1;", "const VERSION = 2;");
  writeFileSync(place, program);
  return folder;
}

const RIGHT = { permission: "process_exec", scopes: ["entry.mjs"] };

/** What the tool of the pack says of its version, in a run of the person. */
async function versionInRun(): Promise<string> {
  const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));
  const server = await shop.modelSays([
    search("v-1", { query: "echo" }),
    search("v-2", { load: [TOOL] }),
    search("v-3", { call: TOOL, arguments: { text: "which" } }),
    says(text("Τέλος.")),
  ]);
  const done = await shop.cli(["run", "Ποια έκδοση;", "-m", "ask", "--json"]);
  expect(done.exit, done.out + done.err).toBe(0);
  const said = server.player.requests
    .at(-1)
    ?.request.messages.filter(({ role }) => role === "tool");
  return /\{"version":(\d)\}/.exec((said ?? []).map((one) => one.text).join("\n"))?.[1] ?? "none";
}

/** It ends with 2 before anybody is asked, and the store and the gate have nothing new. */
async function isRefused(folder: string, ...more: string[]): Promise<string> {
  const { organ_id } = loadSource(folder).manifest;
  const [before, live] = [await candidatesOf(shop, organ_id), await changes.live(organ_id)];
  const done = await add(folder, "y", ...more);
  expect(done.exit, done.out + done.err).toBe(2);
  expect(done.screen).not.toContain(QUESTION);
  expect(await candidatesOf(shop, organ_id)).toEqual(before);
  expect(await changes.live(organ_id)).toBe(live);
  expect(done.out).toBe("");
  return done.err;
}

describe("a second version of a plugin that is in use", () => {
  it(
    "is refused before the question when it asks for more, and the way that is said works",
    async () => {
      const wider = second((organ) => {
        organ.permissions = [RIGHT, { permission: "fs_read", scopes: ["."] }];
      });
      const said = await isRefused(wider);
      expect(said).toContain(`cannot come in the place of the ${PACK} that is in use`);
      expect(said).toContain("+ it asks also for this: reads files, in your project");
      expect(said).toContain(`plugin off ${PACK}`);
      expect(said).toContain("--rights process_exec");
      // With only the rights of the old one it comes to the question.
      const fewer = await add(wider, "n", "--rights", "process_exec");
      expect(fewer.exit, fewer.out + fewer.err).toBe(3);
      expect(fewer.err).toContain("0.2.0, in the place of 0.1.0");
      expect(fewer.err).toContain("✓ starts programs, only entry.mjs");
      expect(fewer.err).toContain("– reads files, in your project");
    },
    LONG,
  );

  it(
    "is refused before the question when a right is for more places, or for others, or is gone",
    async () => {
      const all = await isRefused(
        second((organ) => {
          organ.permissions = [{ ...RIGHT, scopes: ["."] }];
        }),
      );
      expect(all).toContain("+ it asks also for this: starts programs, all of its own");
      expect(all).toContain("- it does not name this any more: starts programs, only entry.mjs");
      // Allowing fewer rights is no way out of this one.
      expect(all).not.toContain("--rights");
      const two = second((organ) => {
        organ.permissions = [{ ...RIGHT, scopes: ["entry.mjs", "more.mjs"] }];
      });
      writeFileSync(join(two, "more.mjs"), "export const more = 1;\n");
      const more = await isRefused(two);
      expect(more).toContain("+ it asks also for this: starts programs, only more.mjs");
    },
    LONG,
  );

  it(
    "is refused before the question when somebody else owns it",
    async () => {
      const said = await isRefused(
        second((organ) => {
          organ.owner = "somebody-else";
        }),
      );
      expect(said).toContain("* its owner is somebody-else, and it was owner");
    },
    LONG,
  );

  it(
    "is refused before the question when it is the very version that is in use",
    async () => {
      expect(await isRefused(first())).toContain("is in use already");
    },
    LONG,
  );

  it(
    "is refused by the gate when something else of its organ.json is new, and the change does not stay open",
    async () => {
      const done = await add(
        second((organ) => {
          organ.uninstall = ["Κάτι άλλο"];
        }),
      );
      expect(done.exit, done.out + done.err).toBe(1);
      expect(done.err).toContain("ERR_MORE_RIGHTS");
      expect(done.err).toContain("/uninstall");
      expect(done.err).toContain(`plugin off ${PACK}`);
      const open = (await changesOf(shop, PACK)).filter(({ status }) => status !== "promoted");
      expect(open).toEqual([]);
    },
    LONG,
  );

  it(
    "comes in the place of the first with the same rights, and a run of the person uses it then",
    async () => {
      expect(await versionInRun()).toBe("1");
      const shown = await comesIntoUse(PACK, second());
      expect(shown).toContain(`A new version of ${PACK}, which is in use`);
      expect(shown).toContain("version: 0.2.0, in the place of 0.1.0");
      // The question names rights, so they are shown.
      expect(shown).toContain("✓ starts programs, only entry.mjs");
      expect(await versionInRun()).toBe("2");
    },
    LONG,
  );
});

describe("what else stands under the ID of a plugin", () => {
  it(
    "another change that is open is named, with the way to take it back",
    async () => {
      const id = "guest-open";
      const one = strangers.folder(TEMPLATE, id);
      expect((await add(one)).exit).toBe(0);
      const other = strangers.folder(TEMPLATE, id, (organ) => {
        organ.version = "0.2.0";
      });
      const said = await isRefused(other);
      const [, short = ""] = /undo (\S+)`/.exec(said) ?? [];
      const undone = await shop.cli(["undo", short, "--yes"]);
      expect(undone.exit, undone.out + undone.err).toBe(0);
      const done = await add(other);
      expect(done.exit, done.out + done.err).toBe(0);
      // The gate has said its word, so the same version is on its way: there is nothing left to add.
      const [change] = await changesOf(shop, id);
      await changes.decide(change?.candidate_id ?? "", "accept");
      expect(await isRefused(other)).toContain("is open, and a part has one at a time");
    },
    LONG,
  );

  it(
    "a part in use that is no plugin keeps its name",
    async () => {
      const skill = "---\nname: notes\ndescription: Σημειώσεις\n---\n\nΓράφε σύντομα.\n";
      await changes.tried("notes-1", "skill.notes", { "SKILL.md": skill });
      expect(await isRefused(strangers.folder(TEMPLATE, "skill.notes"))).toContain(
        "a part in use that is no plugin",
      );
    },
    LONG,
  );

  it(
    "a version in use whose files were changed is said to be damaged, and is never taken for none",
    async () => {
      const wider = second((organ) => {
        organ.permissions = [RIGHT, { permission: "fs_read", scopes: ["."] }];
      });
      /** Somebody else has taken the right to write, and leaves another text there while this looks. */
      const damaged = async (place: string, body: string, look: () => Promise<void>) => {
        const bytes = readFileSync(place);
        chmodSync(place, 0o644);
        writeFileSync(place, body);
        try {
          await look();
        } finally {
          writeFileSync(place, bytes);
          chmodSync(place, 0o444);
        }
      };
      // What lies in the live folder is not what the kernel starts, and it says nothing about the rights.
      const live = changes.liveFile(PACK, "organ.json");
      await damaged(live, "{", async () => {
        expect(await isRefused(wider)).toContain("+ it asks also for this: reads files");
      });
      const sha256 = (await changes.live(PACK)) ?? "";
      const kept = join(live, "..", "..", "versions", sha256, "organ.json");
      const lie = readFileSync(kept, "utf8").replace("process_exec", "remote_shell");
      for (const body of ["{", lie])
        await damaged(kept, body, async () => {
          expect(await isRefused(wider)).toContain("cannot be read");
        });
      // Nothing of that has changed the version in use.
      expect(await versionInRun()).toBe("2");
    },
    LONG,
  );

  it(
    "one that was put away is not brought back by a new version, and as a new part with another ID it can come",
    async () => {
      const off = await shop.cli(["plugin", "off", PACK]);
      expect(off.exit, off.out + off.err).toBe(0);
      const edit = (organ: Organ) => {
        organ.version = "0.3.0";
        organ.permissions = [RIGHT, { permission: "fs_read", scopes: ["."] }];
      };
      const said = await isRefused(second(edit));
      expect(said).toContain("is in the archive");
      expect(said).toContain(`plugin on ${PACK}`);
      // The way out that is said to whoever wants the wider version.
      const done = await add(second(edit, "guest-echo-2"));
      expect(done.exit, done.out + done.err).toBe(0);
      expect(done.err).toContain("Plugin guest-echo-2 from a folder of somebody else");
      expect(done.err).toContain("✓ reads files, in your project");
      const on = await shop.cli(["plugin", "on", PACK]);
      expect(on.exit, on.out + on.err).toBe(0);
    },
    LONG,
  );
});
