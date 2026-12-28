/**
 * `config export` and `config import`: what a person has set up goes to another computer of theirs in one file (f-more-2 §4). Two real homes
 * and the real program. What gives a right is shown and asked about by itself, because the file can come from a stranger.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileOf, unpack } from "../src/settings/moving.ts";
import { cli } from "./support/terminal.ts";

let room: string;
let [old, fresh, me, other]: string[] = [];
beforeEach(() => {
  room = realpathSync(mkdtempSync(join(tmpdir(), "config-move-")));
  [old, fresh, me, other] = ["old/app", "new/app", "old", "new"].map((name) => join(room, name));
  for (const one of [old, fresh])
    mkdirSync(join(one as string, "config"), { recursive: true, mode: 0o700 });
});
afterEach(() => rmSync(room, { recursive: true, force: true }));

const put = (home: string | undefined, path: string, text: string, mode = 0o600) => {
  const place = join(home as string, path);
  mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
  writeFileSync(place, text, { mode });
};
const at = (home: string | undefined, path: string) => join(home as string, path);
const has = (home: string | undefined, path: string) => readFileSync(at(home, path), "utf8");
const file = () => join(room, "mine.json");
const from = (
  home: string | undefined,
  user: string | undefined,
  words: string[],
  more: object = {},
) => cli(words, { env: { APP_HOME: home as string, HOME: user as string }, cwd: room, ...more });
const pack = (...words: string[]) => from(old, me, ["config", "export", file(), ...words]);
const bringIn = (words: string[] = [], more: object = {}) =>
  from(fresh, other, ["config", "import", file(), ...words], more);

/** A home that somebody has used for a while. */
function used(): void {
  put(old, "SOUL.md", "Μίλα απλά.\n");
  put(old, "instructions/mine.md", "Write short sentences.\n");
  put(old, "skills/day/SKILL.md", "---\nname: day\ndescription: the day\n---\nSay the day.\n");
  put(old, "skills/day/say.sh", "#!/bin/sh\ndate\n", 0o700);
  put(
    old,
    "memory/20_semantic/port.md",
    "---\nid: note-port\n---\nThe API listens on port 4470.\n",
  );
  put(old, "config/terminal.json", '{"vim":true}\n');
  put(old, "config/rules.toml", '[[rules]]\nid = "mine"\neffect = "allow"\n');
  put(old, "config/sandbox.json", JSON.stringify({ tools: [`${me}/tools/`, "/opt/x/"], path: [] }));
}

describe("config export", () => {
  it("takes what the person has written, and nothing that is a secret, a yes or the work of a run", async () => {
    used();
    put(old, "secrets/key", "sk-1\n");
    put(old, "state/harness.db", "x");
    put(old, "run/kernel.token", "x");
    put(old, "logs/a.log", "x");
    put(old, "store/a", "x");
    put(old, "config/hooks.json", "{}");
    put(old, "config/external.json", "{}");
    put(old, "config/webhooks.json", "{}");
    put(old, "config/private-words.toml", 'words = ["Όλυμπος"]\n');
    put(old, "memory/private/diary.md", "Αγαπητό ημερολόγιο\n");
    const said = await pack("--json");
    expect(said.exit, said.err).toBe(0);
    const { files, left_out } = said.json() as {
      files: string[];
      left_out: { path: string; why: string }[];
    };
    expect(files).toEqual([
      "SOUL.md",
      "config/rules.toml",
      "config/sandbox.json",
      "config/terminal.json",
      "instructions/mine.md",
      "memory/20_semantic/port.md",
      "skills/day/SKILL.md",
      "skills/day/say.sh",
    ]);
    expect(left_out).toEqual([
      { path: "memory/private/diary.md", why: expect.stringContaining("private") },
    ]);
    // Only this user can read it, and it does not say who that is.
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(has(room, "mine.json")).not.toContain(me);
    expect(has(room, "mine.json")).not.toContain("Όλυμπος");
  });

  it("takes your themes and styles along, and not which conversation has which style", async () => {
    put(old, "config/themes/paper.json", '{ "background": "light" }');
    put(old, "config/styles/letter.md", "Γράψε σαν γράμμα.\n");
    put(old, "config/chosen-styles/standard", "letter\n");
    put(old, "config/chosen-styles/session-1", "short\n");
    const { files } = (await pack("--json")).json() as { files: string[] };
    expect(files).toEqual([
      "config/chosen-styles/standard",
      "config/styles/letter.md",
      "config/themes/paper.json",
    ]);
  });

  it("leaves out a file with what looks like a key, a link and what is no text, and names each", async () => {
    used();
    const key = ["sk", "live", "4f9aQ2mZx81LpT7vB3nK"].join("-");
    put(old, "config/models.json", `{"api_key": "${key}"}`);
    symlinkSync("/etc/hosts", at(old, "instructions/hosts.md"));
    writeFileSync(at(old, "skills/day/picture.png"), Buffer.from([0x89, 0x50, 0xff, 0x00]));
    put(old, "skills/day/half.md", "a\u0000b\n");
    put(old, "skills/day/.env", "A=1\n");
    const said = await pack();
    expect(said.exit, said.err).toBe(0);
    const told = `${said.out}${said.err}`;
    expect(told).toMatch(/config\/models\.json.*key.*line 1/u);
    expect(told).toMatch(/instructions\/hosts\.md.*link/u);
    expect(told).toMatch(/skills\/day\/picture\.png.*no text/u);
    expect(told).toMatch(/skills\/day\/half\.md.*no text/u);
    expect(told).toMatch(/skills\/day\/\.env.*keys/u);
    expect(told).not.toContain(key);
    expect(has(room, "mine.json")).not.toContain(key);
  });

  it("shows a name with a sign that hides or moves something as text, and tells the paths that would come back wrong", async () => {
    put(old, "skills/day/a\u001b[2Jb\u202ec.md", "x");
    const said = await pack();
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toMatch(/skills\/day\/.*b.*c\.md.*hidden signs/u);
    for (const sign of ["\u001b[2J", "\u202e"]) expect(said.err).not.toContain(sign);
  });

  it("changes no address when the home is the whole disk or has no name", async () => {
    const search = '{"address": "https://search.example.org//a", "folder": ""}\n';
    for (const home of ["/", ""]) {
      put(old, "config/search.json", search);
      const said = await from(old, home, ["config", "export", file()]);
      expect(said.exit, said.err).toBe(0);
      const { files } = JSON.parse(has(room, "mine.json")) as { files: { text: string }[] };
      expect([home, files.map(({ text }) => text)]).toEqual([home, [search]]);
      rmSync(file());
    }
  });

  it("writes no file that the import would refuse for its size", () => {
    // Each of these signs is one letter here and six in the file.
    const text = "\u0001".repeat(1 << 20);
    const many = Array.from({ length: 12 }, (_, at) => ({ path: `memory/${at}.md`, text }));
    expect(() => fileOf(many, "2026-12-28")).toThrow(/MiB/u);
  });

  it("writes over nothing, and says it when there is nothing to take", async () => {
    const nothing = await pack();
    expect([nothing.exit, existsSync(file())]).toEqual([0, false]);
    expect(nothing.out).toContain("nothing");
    used();
    writeFileSync(file(), "mine");
    const said = await pack();
    expect([said.exit, has(room, "mine.json")]).toEqual([2, "mine"]);
    expect(said.err).toContain("is there already");
  });
});

describe("config import", () => {
  it("asks once for the words and once more for what gives a right, and shows the whole of that", async () => {
    used();
    expect((await pack()).exit).toBe(0);
    const replies: [string, string][] = [
      ["Write these 6 files?", "y"],
      ["Write these 2 too?", "y"],
    ];
    const said = await bringIn([], { isTerminal: true, replies });
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain('effect = "allow"');
    expect(has(fresh, "SOUL.md")).toBe("Μίλα απλά.\n");
    expect(has(fresh, "skills/day/say.sh")).toBe("#!/bin/sh\ndate\n");
    expect(statSync(at(fresh, "skills/day/say.sh")).mode & 0o777).toBe(0o700);
    expect(statSync(at(fresh, "SOUL.md")).mode & 0o777).toBe(0o600);
    expect(statSync(at(fresh, "memory/20_semantic")).mode & 0o777).toBe(0o700);
    // The folder of the person has another name here.
    expect(JSON.parse(has(fresh, "config/sandbox.json")).tools).toEqual([
      `${other}/tools/`,
      "/opt/x/",
    ]);
  });

  it("takes a hook for a program and not for words, and tells which yes is still needed", async () => {
    put(old, "hooks/pre.sh", "#!/bin/sh\nexit 0\n", 0o700);
    // It starts a program too, at the bottom of the interface.
    put(old, "config/line.json", JSON.stringify({ command: "date" }));
    // A folder beside that of the person only begins like it.
    put(
      old,
      "config/copies.json",
      JSON.stringify({ [`${me}er/shop`]: ["x"], [me as string]: ["y"] }),
    );
    expect((await pack()).exit).toBe(0);
    const waits = await bringIn(["--yes", "--json"]);
    expect(waits.json()).toMatchObject({
      written: [],
      waiting: ["config/copies.json", "config/line.json", "hooks/pre.sh"],
    });
    expect((await bringIn(["--rights"])).exit).toBe(2);
    const said = await bringIn(["--yes", "--rights"]);
    expect(said.out).toContain("hooks wait for your yes");
    expect(JSON.parse(has(fresh, "config/copies.json"))).toEqual({
      [`${me}er/shop`]: ["x"],
      [other as string]: ["y"],
    });
  });

  it("a no to the rights leaves only those out, and a no to the words writes nothing at all", async () => {
    used();
    expect((await pack()).exit).toBe(0);
    const none = await bringIn([], { isTerminal: true, replies: [["Write these 6 files?", "n"]] });
    expect([none.exit, existsSync(at(fresh, "SOUL.md"))]).toEqual([4, false]);
    const some = await bringIn([], {
      isTerminal: true,
      replies: [
        ["Write these 6 files?", "y"],
        ["Write these 2 too?", "n"],
      ],
    });
    expect(some.exit, some.err).toBe(0);
    expect(existsSync(at(fresh, "SOUL.md"))).toBe(true);
    expect(existsSync(at(fresh, "config/rules.toml"))).toBe(false);
    expect(existsSync(at(fresh, "config/sandbox.json"))).toBe(false);
  });

  it("where nobody sits, --yes is for the words alone, and the rights need their own word", async () => {
    used();
    expect((await pack()).exit).toBe(0);
    expect([(await bringIn()).exit, existsSync(at(fresh, "SOUL.md"))]).toEqual([3, false]);
    const words = await bringIn(["--yes", "--json"]);
    expect(words.exit, words.err).toBe(0);
    expect(words.json()).toMatchObject({
      written: expect.arrayContaining(["SOUL.md", "config/terminal.json"]),
      waiting: ["config/rules.toml", "config/sandbox.json"],
    });
    expect(existsSync(at(fresh, "config/rules.toml"))).toBe(false);
    const rights = await bringIn(["--yes", "--rights", "--json"]);
    expect(rights.json()).toMatchObject({
      written: ["config/rules.toml", "config/sandbox.json"],
      same: expect.arrayContaining(["SOUL.md"]),
    });
  });

  it("writes over nothing that is there, and says what is another one", async () => {
    used();
    expect((await pack()).exit).toBe(0);
    put(fresh, "SOUL.md", "Μίλα επίσημα.\n");
    put(fresh, "instructions/mine.md", "Write short sentences.\n");
    const said = await bringIn(["--yes", "--json"]);
    expect(said.json()).toMatchObject({ different: ["SOUL.md"], same: ["instructions/mine.md"] });
    expect(has(fresh, "SOUL.md")).toBe("Μίλα επίσημα.\n");
  });

  it("refuses a file with a place that no export has, whole, and writes nothing of it", async () => {
    const wrong = [
      "../out.md",
      "/etc/hosts",
      "secrets/key",
      "state/harness.db",
      "config/hooks.json",
      "config/external.json",
      "config/killswitch.json",
      "config/unknown.json",
      "skills/../secrets/key",
      "skills//a.md",
      "skills/a\u0000.md",
      "skills/a\n.md",
      "Skills/a.md",
      "skills/day/.env",
      "skills",
      "",
    ];
    for (const path of wrong) {
      const files = [
        { path: "SOUL.md", text: "x" },
        { path, text: "x" },
      ];
      writeFileSync(file(), JSON.stringify({ format: "harness-config", version: 1, files }));
      const said = await bringIn(["--yes", "--rights"]);
      expect([path, said.exit, existsSync(at(fresh, "SOUL.md"))]).toEqual([path, 2, false]);
    }
    for (const text of [
      "{",
      "[]",
      '{"format":"harness-config","version":2,"files":[]}',
      '{"format":"other","version":1,"files":[]}',
      '{"format":"harness-config","version":1,"files":[{"path":"SOUL.md"}]}',
      '{"format":"harness-config","version":1,"files":[{"path":"SOUL.md","text":"a"},{"path":"SOUL.md","text":"b"}]}',
      '{"format":"harness-config","version":1,"files":[{"path":"skills/a.md","text":"a"},{"path":"skills/A.md","text":"b"}]}',
    ]) {
      writeFileSync(file(), text);
      expect([text, (await bringIn(["--yes"])).exit]).toEqual([text, 2]);
    }
  });

  it("never writes through a link that leads out of the home, and a sign that hides is shown", async () => {
    mkdirSync(join(room, "outside"));
    symlinkSync(join(room, "outside"), at(fresh, "skills"));
    const files = [
      { path: "skills/day/SKILL.md", text: "x" },
      { path: "config/rules.toml", text: 'id = "a\u202eb"\u001b[2J\n' },
    ];
    writeFileSync(file(), JSON.stringify({ format: "harness-config", version: 1, files }));
    const said = await bringIn(["--yes", "--rights"]);
    expect(said.exit).toBe(6);
    expect(existsSync(join(room, "outside", "day"))).toBe(false);
    expect(said.err).toContain("leads out of");
    for (const sign of ["\u202e", "\u001b[2J"]) expect(said.err).not.toContain(sign);
  });

  it("a file that comes to its place in the last moment is not written over", async () => {
    put(fresh, "SOUL.md", "Μίλα επίσημα.\n");
    const failed = await unpack(fresh as string, [{ path: "SOUL.md", text: "Μίλα απλά.\n" }]);
    expect(failed).toEqual([{ path: "SOUL.md", why: expect.stringContaining("EEXIST") }]);
    expect(has(fresh, "SOUL.md")).toBe("Μίλα επίσημα.\n");
  });

  it("the file of the names that others may write is not taken, as with every setting", async () => {
    used();
    expect((await pack()).exit).toBe(0);
    chmodSync(at(fresh, "config"), 0o777);
    const said = await bringIn(["--yes", "--rights"]);
    expect([said.exit, existsSync(at(fresh, "config/rules.toml"))]).toEqual([6, false]);
  });
});
