/**
 * `plugin get`, `plugin updates` and `plugin update` (plan §12, §16.5), with the real program, the real kernel, the real kit and store, and the real
 * git. The place is a repository on the disk of the test behind the server of git itself (`GitPlace`); nothing asks the net.
 * stands in: the word of the gate after a trial (`Changes`), and the replay server for a real model. Nothing else is replaced.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newFolder, removeFolders, writeFile } from "../../../organ-sdk/test/support/folder.ts";
import {
  entryOf,
  LICENSE_TEXT,
  skillEntry,
  writeIndex,
} from "../../../organ-sdk/test/support/place.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes } from "../support/changes.ts";
import { GitPlace } from "../support/git-place.ts";
import { changesOf, ECHO, GREEK, isInStore, type Organ, Strangers } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";

const strangers = new Strangers();
const [FETCH, ADD] = ["Fetch it?", "with these rights?"];
const LONG = 600_000;

let shop: Workshop;
let changes: Changes;
let place: GitPlace;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  place = await GitPlace.open();
  network({ certificates: "place.pem" });
  writeFileSync(join(shop.at.home, "config", "place.pem"), place.cert, { mode: 0o600 });
}, LONG);
afterEach(() => {
  place.asked.length = 0;
  place.instead = () => false;
});
afterAll(async () => {
  await closeReplays();
  strangers.close();
  removeFolders();
  await place.close();
  await shop.close();
});

const network = (settings: object) =>
  writeFileSync(join(shop.at.home, "config", "network.json"), JSON.stringify(settings), {
    mode: 0o600,
  });
const person = (fetchIt: string, addIt: string) => ({
  isTerminal: true,
  replies: [
    [FETCH, fetchIt],
    [ADD, addIt],
  ] as const,
});
const yes = person("y", "y");
const get = (words: readonly string[], who: object = yes) =>
  shop.cli(["plugin", "get", place.address, ...words], who);
const inOne = (said: string) => said.replace(/\s+/g, " ");
/** Nothing of a fetch stays on the disk. */
const left = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith(`plugin-get-${process.pid}-`));

/** The files of a tool pack that gives back its text, as they lie in a repository. */
function pack(
  id: string,
  edit: (organ: Organ) => void = () => {},
  more: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const folder = strangers.folder(ECHO, id, (organ) => {
    organ.prompt_cost_tokens = 800;
    edit(organ);
  });
  const files = readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]);
  return { ...Object.fromEntries(files), LICENSE: LICENSE_TEXT, ...more };
}
/** A place with an index: each plugin in the folder of its name. */
function hub(packs: Readonly<Record<string, Record<string, string>>>, withdrawn: object[] = []) {
  const folder = newFolder();
  const files: Record<string, string> = {};
  for (const [id, own] of Object.entries(packs))
    for (const [name, content] of Object.entries(own)) files[`${id}/${name}`] = content;
  for (const [name, content] of Object.entries(files)) writeFile(folder, name, content);
  writeIndex(
    folder,
    Object.keys(packs).map((id) => entryOf(folder, id)),
    withdrawn as Record<string, unknown>[],
  );
  return { ...files, "hub.json": readFileSync(join(folder, "hub.json"), "utf8") };
}
const versioned = (version: string) => (organ: Organ) => {
  organ.version = version;
};
/** The gate has let it in: from now on it is in use. */
async function inUse(id: string): Promise<void> {
  const [change] = await changesOf(shop, id);
  if (change === undefined) throw new Error(`there is no change of ${id}`);
  await changes.wins(change.candidate_id);
}

/** With it a name before a host looks like a mail address, and no file here has one. */
const AT = "@";

describe("plugin get", () => {
  it(
    "asks for the address first, then goes the way of plugin add, and writes the address and the commit down",
    async () => {
      const commit = place.holds(pack("from-afar"));
      const done = await get(["--license", "MIT"]);
      expect(done.exit, done.err).toBe(0);
      const [first, second] = [done.screen.indexOf(FETCH), done.screen.indexOf(ADD)];
      expect(first).toBeGreaterThan(0);
      expect(second).toBeGreaterThan(first);
      expect(done.screen.slice(0, first)).toContain(place.address);
      expect(inOne(done.screen)).toContain(`from: ${place.address}, commit ${commit}`);
      const [change] = await changesOf(shop, "from-afar");
      expect(change?.manifest.origin).toMatchObject({ kind: "imported", license: "MIT" });
      expect(change?.manifest.origin.reference).toMatch(
        new RegExp(`^plugin get ${place.address} at ${commit}, pin [0-9a-f]{64}$`),
      );
      // The files are gone again, so the way to try it begins with a copy that stays.
      expect(inOne(done.out)).toContain(`plugin get ${place.address} --at ${commit} --to FOLDER`);
      expect(left()).toEqual([]);
    },
    LONG,
  );

  it(
    "asks nobody anything without a yes: no request leaves, and nothing is stored",
    async () => {
      place.holds(pack("never-came"));
      const no = await get(["--license", "MIT"], person("n", "y"));
      expect([no.exit, no.err]).toEqual([3, expect.stringContaining("nothing was fetched")]);
      const nobody = await get(["--license", "MIT"], {});
      expect([nobody.exit, nobody.err]).toEqual([
        3,
        expect.stringContaining("nobody can be asked"),
      ]);
      for (const typed of [
        "http://a.example/x",
        "ext::sh -c id",
        "/tmp",
        `https://u:p${AT}a.example/x`,
      ]) {
        const wrong = await shop.cli(["plugin", "get", typed], yes);
        expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining("no address")]);
        expect(wrong.out).toBe("");
      }
      const at = await get(["--at", "--upload-pack=x"], yes);
      expect(at.exit).toBe(2);
      expect(place.asked).toEqual([]);
      expect(await isInStore(shop, "never-came")).toBe(false);
    },
    LONG,
  );

  it(
    "shows a place with an index as plugin look does, and takes the one that is named",
    async () => {
      const commit = place.holds(
        hub({ "one-of-two": pack("one-of-two"), "two-of-two": pack("two-of-two") }),
        "v1",
      );
      const seen = await get([]);
      expect(seen.exit, seen.err).toBe(0);
      expect(seen.out).toContain("2 plugins in this place.");
      expect(seen.out).toContain(`plugin get ${place.address} NAME`);
      expect(seen.out).not.toContain("PLACE");
      const taken = await get(["two-of-two", "--at", "v1"]);
      expect(taken.exit, taken.err).toBe(0);
      const [change] = await changesOf(shop, "two-of-two");
      expect(change?.manifest.origin.reference).toContain(` at ${commit}, `);
      expect(await isInStore(shop, "one-of-two")).toBe(false);
    },
    LONG,
  );

  it(
    "leaves the files in a folder that the person names, and never writes into one that is there",
    async () => {
      place.holds(pack("kept-here"));
      const to = join(newFolder(), "kept");
      const done = await get(["--to", to, "--license", "MIT"], person("y", "n"));
      expect(done.exit).toBe(3);
      expect(done.err).toContain("nothing was added");
      expect(readdirSync(to)).toContain("organ.json");
      expect(existsSync(join(to, ".git"))).toBe(false);
      const looked = await shop.cli(["plugin", "look", to]);
      expect(looked.exit, looked.err).toBe(0);
      place.asked.length = 0;
      const again = await get(["--to", to]);
      expect([again.exit, again.err]).toEqual([2, expect.stringContaining("is there already")]);
      const inside = await get(["--to", join(shop.at.home, "mine")]);
      expect(inside.exit).toBe(2);
      expect(place.asked).toEqual([]);
    },
    LONG,
  );

  it(
    "takes a skill of the place by its own way, and refuses a plugin with a link in it",
    async () => {
      const folder = newFolder();
      const files = {
        "notes/SKILL.md": "---\nname: tide-notes\ndescription: How to read tides.\n---\nLook up.\n",
        "notes/LICENSE": LICENSE_TEXT,
      };
      for (const [name, content] of Object.entries(files)) writeFile(folder, name, content);
      writeIndex(folder, [], [], { skills: [skillEntry(folder, "skill.tide-notes", "notes")] });
      place.holds({ ...files, "hub.json": readFileSync(join(folder, "hub.json"), "utf8") });
      const done = await get(["skill.tide-notes"], {
        isTerminal: true,
        replies: [
          [FETCH, "y"],
          ["Copy this one?", "y"],
        ],
      });
      expect(done.exit, done.err).toBe(0);
      expect(readFileSync(join(shop.at.home, "skills/tide-notes/SKILL.md"), "utf8")).toBe(
        files["notes/SKILL.md"],
      );
      rmSync(join(shop.at.home, "skills"), { recursive: true });

      place.holds(pack("has-a-link"));
      place.link("/etc/hosts", "more.txt");
      const refused = await get(["--license", "MIT"]);
      expect([refused.exit, refused.err]).toEqual([2, expect.stringContaining("ERR_LINK")]);
      expect(await isInStore(shop, "has-a-link")).toBe(false);
    },
    LONG,
  );

  it(
    "says why nothing came, in both languages, and goes around no proxy of a company",
    async () => {
      const none = await get(["--at", "v404"]);
      expect([none.exit, none.err]).toEqual([6, expect.stringContaining("has no v404 there")]);
      place.instead = (_request, response) => {
        response.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
        return true;
      };
      const env = { ...shop.env, ...GREEK };
      const closed = await get([], { isTerminal: true, replies: [["Να κατέβει;", "ν"]], env });
      expect([closed.exit, inOne(closed.err)]).toEqual([
        6,
        expect.stringContaining("Κωδικός δεν ζητιέται"),
      ]);
      network({ certificates: "place.pem", proxy: "http://127.0.0.1:9" });
      const around = await shop.cli(["plugin", "get", `git${AT}git.example:owner/hub`], yes);
      expect([around.exit, around.err]).toEqual([2, expect.stringContaining("names a proxy")]);
      network({ certificates: "place.pem" });
      expect(left()).toEqual([]);
    },
    LONG,
  );
});

describe("plugin updates and plugin update", () => {
  const ID = "grows";
  const first = () => pack(ID, versioned("1.0.0"));
  beforeAll(async () => {
    place.holds(hub({ [ID]: first() }));
    const done = await get([ID]);
    if (done.exit !== 0) throw new Error(done.err);
    await inUse(ID);
    place.asked.length = 0;
  }, LONG);

  const updates = async () => {
    const said = await shop.cli(["plugin", "updates", "--json"]);
    return { said, plugins: (said.json() as { plugins: Record<string, unknown>[] }).plugins };
  };
  /** The address is known, so only the question about the plugin itself comes. */
  const update = (answer = "y") =>
    shop.cli(["plugin", "update", ID], { isTerminal: true, replies: [[ADD, answer]] });

  it(
    "says what each place has now, and asks for no file as long as nothing is new",
    async () => {
      const same = await updates();
      expect(same.plugins).toMatchObject([{ id: ID, in_use: "1.0.0", step: "same" }]);
      expect(place.asked.filter((line) => line.startsWith("POST")).length).toBeLessThan(2);
      place.asked.length = 0;
      const nothing = await shop.cli(["plugin", "update", ID]);
      expect([nothing.exit, inOne(nothing.out)], nothing.err).toEqual([
        0,
        expect.stringContaining(`${ID} is as it lies there: commit `),
      ]);
      expect(place.asked.filter((line) => line.startsWith("POST")).length).toBeLessThan(2);
      place.holds({ ...hub({ [ID]: first() }), "README.md": "words\n" });
      const other = await shop.cli(["plugin", "updates"]);
      expect(other.out).toContain("this plugin has not changed");
      place.holds(hub({ [ID]: pack(ID, versioned("1.1.0")) }));
      const newer = await shop.cli(["plugin", "updates"]);
      expect(newer.out).toContain(`${ID} 1.0.0: 1.1.0 is there`);
      expect(newer.out).toContain("plugin update NAME");
      expect(left()).toEqual([]);
    },
    LONG,
  );

  it(
    "says that the place has withdrawn what is in use, has it no more, or does not answer",
    async () => {
      const why = "It loses lines.";
      place.holds(
        hub({ [ID]: pack(ID, versioned("1.2.0")) }, [{ id: ID, version: "1.0.0", pin: null, why }]),
      );
      const withdrawn = await shop.cli(["plugin", "updates"]);
      expect(inOne(withdrawn.out)).toContain("has WITHDRAWN the version that you use");
      expect(withdrawn.out).toContain(why);
      place.holds(hub({ "somebody-else": pack("somebody-else") }));
      expect((await updates()).plugins).toMatchObject([{ id: ID, step: "gone" }]);
      place.instead = (_request, response) => {
        response.writeHead(500).end();
        return true;
      };
      const { said, plugins } = await updates();
      expect([said.exit, plugins]).toMatchObject([6, [{ id: ID, step: "failed", newest: null }]]);
    },
    LONG,
  );

  it(
    "shows tools and words that are different, and asks nothing where the gate takes no such version",
    async () => {
      const files = pack(ID, versioned("2.0.0"), { "more.md": "one\ntwo\n" });
      const tools = JSON.parse(files["tools.json"] ?? "[]");
      tools[0].description = "Gives back what it gets, twice.";
      tools[0].reads_only = false;
      const [name] = [tools[0].name];
      place.holds(hub({ [ID]: { ...files, "tools.json": JSON.stringify(tools, null, 2) } }));
      const no = await update();
      expect(no.exit, no.err).toBe(2);
      expect(no.screen).not.toContain(ADD);
      expect(inOne(no.err)).toContain("this one has others: tools.json");
      expect(no.err).toContain(`plugin off ${ID}`);
      expect(await changesOf(shop, ID)).toHaveLength(1);
      const screen = inOne(no.screen);
      expect(screen).toContain("What is different from 1.0.0, which is in use:");
      expect(screen).toMatch(/files:.*\+ more\.md.*\* tools\.json/);
      expect(screen).toContain("more.md: 2 lines more, 0 less");
      expect(screen).toContain(`what ${name} does`);
      expect(screen).toContain("is: Gives back what it gets, twice.");
      expect(screen).toContain("it said that it only reads, and does NOT say so any more");
    },
    LONG,
  );

  it(
    "shows files and rights before the question, and the version in use stays until the gate",
    async () => {
      const files = pack(ID, versioned("2.0.0"), { "more.md": "one\ntwo\n" });
      place.holds(hub({ [ID]: files }));
      const no = await update("n");
      expect(no.exit, no.out).toBe(3);
      const screen = inOne(no.screen);
      expect(screen).toMatch(/files:.*\+ more\.md/);
      expect(screen).toContain("rights: the same as before");
      expect(screen.indexOf("What is different")).toBeLessThan(
        screen.indexOf("Add this new version"),
      );
      const live = (await shop.at.system.call("store.list_artifacts", { limit: 200 })).items.find(
        ({ artifact_id }) => artifact_id === ID,
      );
      const done = await update();
      expect(done.exit, done.err).toBe(0);
      const now = (await shop.at.system.call("store.list_artifacts", { limit: 200 })).items.find(
        ({ artifact_id }) => artifact_id === ID,
      );
      expect(now?.current_sha256).toBe(live?.current_sha256);
      const [change] = await changesOf(shop, ID);
      expect(change?.manifest.version).toBe("2.0.0");
      expect(change?.manifest.origin.license).toBe("MIT");
      await shop.at.system.call("promotion.reject", {
        candidate_id: change?.candidate_id ?? "",
        reason: "the test goes on",
      });
    },
    LONG,
  );

  it(
    "gives no right that the version in use does not have, and says which it asks for",
    async () => {
      const more = (organ: Organ) => {
        organ.version = "3.0.0";
        organ.permissions = [
          ...(organ.permissions as object[]),
          { permission: "fs_read", scopes: ["."] },
        ];
      };
      place.holds(hub({ [ID]: pack(ID, more) }));
      const done = await update();
      expect(done.exit, done.out).toBe(0);
      const screen = inOne(done.screen);
      expect(screen).toContain("+ it asks also for this: reads files");
      expect(screen).toContain("gets none of them by an update");
      const [change] = await changesOf(shop, ID);
      const organ = change?.organSha256;
      expect(organ).toBeDefined();
      expect(change?.contract.change).toContain("process_exec");
      expect(change?.contract.change).not.toContain("fs_read");
      // One change of a part at a time.
      place.holds(hub({ [ID]: pack(ID, versioned("3.1.0")) }));
      const second = await update();
      expect([second.exit, second.err]).toEqual([2, expect.stringContaining("is open")]);
    },
    LONG,
  );

  it(
    "looks nowhere for a plugin that came from a folder",
    async () => {
      const folder = strangers.folder(ECHO, "from-here");
      const added = await shop.cli(["plugin", "add", folder, "--license", "MIT"], {
        isTerminal: true,
        replies: [[ADD, "y"]],
      });
      expect(added.exit, added.err).toBe(0);
      await inUse("from-here");
      const said = await shop.cli(["plugin", "update", "from-here"]);
      expect([said.exit, said.err]).toEqual([
        2,
        expect.stringContaining("did not come from an address"),
      ]);
      const none = await shop.cli(["plugin", "update", "nobody"]);
      expect([none.exit, none.err]).toEqual([2, expect.stringContaining("No plugin nobody")]);
      expect((await updates()).plugins.map(({ id }) => id)).toEqual([ID]);
    },
    LONG,
  );
});
