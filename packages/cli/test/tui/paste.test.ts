/**
 * `/paste` (plan §13, M1.9): a picture out of the clipboard goes with the next message. The terminal, the desk, the kernel and the maker of pictures
 * are real. stands in: the program that reads the clipboard (`played-clipboard.mjs`), so no test touches the one of a person.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { writePng } from "../../../tools/src/files/picture/png.ts";
import { pasteProgram } from "../../src/tui/clipboard.ts";
import { hasAttached } from "../../src/work/attach.ts";
import { keepPasted } from "../../src/work/pasted.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
const CLIPBOARD = fileURLToPath(new URL("../support/played-clipboard.mjs", import.meta.url));
let shop: Workshop;
const open: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  await closeReplays();
  rmSync(join(shop.at.home, "pasted"), { recursive: true, force: true });
});
afterAll(() => shop.close());

const shot = (width = 40, height = 30) =>
  writePng({ width, height, data: new Uint8Array(width * height * 4).fill(200) });
/** What lies in the clipboard. */
const holds = (kind: string, content?: Uint8Array | string, name = "clipboard.png") => {
  const place = join(shop.at.home, name);
  if (content !== undefined) writeFileSync(place, content);
  return { HARNESS_PASTE_PROGRAM: JSON.stringify([process.execPath, CLIPBOARD, kind, place]) };
};
async function fresh(env: Record<string, string>): Promise<Opened> {
  const one = new Opened(shop, { env });
  open.push(async () => {
    await one.desk.close(5_000);
    await one.kernel.close();
  });
  await one.desk.open();
  return one;
}
type Scene = Awaited<ReturnType<Workshop["scene"]>>;
const heard = (server: Scene) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));
const over = async (one: Opened, count = 1) =>
  until(() => one.desk.task === null && one.of("receipt").length === count);

describe("/paste on the real screen", () => {
  it("puts a mark into the line, one press takes it away again, and the picture goes with the message that has it", async () => {
    const server = await shop.scene([says(text("Γκρι.")), says(text("Τίποτα."))]);
    shop.sees(2_000);
    const on = new Terminal(shop, { env: holds("mac", shot(1_200, 800)) });
    open.push(() => on.close());
    await on.sees("nothing works and nothing waits");
    on.type("/paste", KEY.enter);
    await on.sees("[picture 1: 1200 × 800]");
    on.save("paste");
    on.type(KEY.backspace);
    await on.seesNot("[picture 1");
    on.type("/paste", KEY.enter);
    await on.sees("[picture 2: 1200 × 800]");
    on.type(" Τι χρώμα έχει;", KEY.enter);
    await on.sees("Γκρι.");
    const [first = ""] = heard(server);
    // The one whose mark was deleted stays behind.
    expect(first.split("[image]")).toHaveLength(2);
    expect(first).not.toContain("picture 1");
    expect(first).toMatch(/\[picture 2: 1200 × 800 · [0-9a-f]{12}\] Τι χρώμα έχει;/u);
    expect(first).toContain("Attached by the person");
    // The next message has none of its own.
    on.type("Και τώρα;", KEY.enter);
    await on.sees("Τίποτα.");
    expect((heard(server).at(-1) ?? "").split("[image]")).toHaveLength(2);
  });
});

describe("/paste without a line to write into", () => {
  it("goes with the next message, once, and /paste none takes it away", async () => {
    const server = await shop.scene([1, 2, 3].map(() => says(text("Ναι."))));
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    expect(one.lines.join("\n")).toContain("[picture 1: 40 × 30] goes with your next message");
    await one.desk.submit("/paste none");
    await one.desk.submit("Χωρίς");
    await over(one);
    expect(heard(server)[0]).not.toContain("[image]");
    await one.desk.submit("/paste");
    await one.desk.submit("Με");
    await over(one, 2);
    expect((heard(server).at(-1) ?? "").split("[image]")).toHaveLength(2);
    expect(one.lines.join("\n")).toMatch(/goal: Με \[picture 2: 40 × 30 · [0-9a-f]{12}\]/u);
    await one.desk.submit("Πάλι");
    await over(one, 3);
    expect(one.lines.at(-3)).toBe("goal: Πάλι");
  });

  it("takes the file that was copied in the Finder, when it is a picture", async () => {
    shop.sees(2_000);
    const one = await fresh(holds("file", shot(50, 20)));
    await one.desk.submit("/paste");
    expect(one.lines.join("\n")).toContain("[picture 1: 50 × 20]");
  });

  it("waits for no file that is only a pipe with the name of a picture", async () => {
    shop.sees(2_000);
    const env = holds("file", undefined, "pipe.png");
    execFileSync("mkfifo", [join(shop.at.home, "pipe.png")]);
    const one = await fresh(env);
    const said = one.desk.submit("/paste");
    await until(() => one.lines.some((line) => line.includes("no picture in the clipboard")));
    await said;
  });

  it.each([
    ["nothing is in the clipboard", () => holds("none"), /no picture in the clipboard/u],
    ["there are words in it", () => holds("raw", "μόνο λόγια"), /no picture in the clipboard/u],
    [
      "a file that is no picture was copied",
      () => holds("file", "a letter", "letter.txt"),
      /no picture in the clipboard/u,
    ],
    ["the picture is damaged", () => holds("raw", shot().subarray(0, 60)), /cannot be shown/u],
    ["the program fails", () => holds("fail"), /could not be read: execution error/u],
    ["there is no program", () => ({ HARNESS_PASTE_PROGRAM: "" }), /@FILE names a picture/u],
    [
      "the person is here over ssh",
      () => ({ ...holds("raw", shot()), SSH_CONNECTION: "a 1 b 2" }),
      /over ssh/u,
    ],
  ])("says one sentence when %s, and keeps nothing", async (_what, env, says) => {
    shop.sees(2_000);
    const one = await fresh(env());
    await one.desk.submit("/paste");
    const said = one.lines.filter((line) => line.startsWith("note:"));
    expect(said.join("\n")).toMatch(says);
    expect(said.join("\n")).not.toContain("\u001b");
    expect(() => readdirSync(join(shop.at.home, "pasted"))).toThrow("ENOENT");
  });

  it("says before anything is read that this model gets none, and how that is switched on", async () => {
    await shop.scene([says(text("Ναι."))]);
    shop.sees(null);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    expect(one.lines.join("\n")).toMatch(/replay-model gets no pictures.*--picture/u);
    expect(() => readdirSync(join(shop.at.home, "pasted"))).toThrow("ENOENT");
  });

  it("speaks Greek", async () => {
    shop.sees(2_000);
    const one = await fresh({ ...holds("raw", shot()), LANG: "el_GR.UTF-8" });
    await one.desk.submit("/paste");
    expect(one.lines.join("\n")).toContain(
      "[picture 1: 40 × 30] πηγαίνει με το επόμενο μήνυμά σου",
    );
  });
});

describe("a picture that was given by hand", () => {
  it("goes to a task that works, and to one that waits", async () => {
    let go: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      go = done;
    });
    // The first answer has no end until then, so the task works while the others are given to it.
    const server = await shop.scene(
      [says(text("Ένα"), text(".", 1)), says(text("Δύο.")), says(text("Τρία."))],
      { sleep: () => held },
    );
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    const first = one.desk.submit("Αρχή");
    await until(() => server.player.requests.length === 1);
    await one.desk.submit("/paste");
    await one.desk.submit("Και αυτό");
    await one.desk.submit("/paste");
    await one.desk.queue("Μετά αυτό");
    expect(heard(server)).toHaveLength(1);
    go();
    await first;
    await until(() => heard(server).length === 3);
    const [, works = "", waits = ""] = heard(server);
    expect(works).toContain("Και αυτό [picture 1: 40 × 30");
    expect(works).toContain("[image]");
    expect(works).not.toContain("Μετά αυτό");
    expect(waits).toContain("Μετά αυτό [picture 2: 40 × 30");
  });

  it("is shown once more by the handle that stands beside it, and never as letters", async () => {
    await shop.scene([says(text("Ναι."))]);
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    const folder = join(shop.at.home, "pasted");
    const content = readFileSync(join(folder, readdirSync(folder)[0] ?? ""));
    const handle = `evidence://${createHash("sha256").update(content).digest("hex")}`;
    const server = await shop.modelSays([
      calls(call("c1", "read"), args({ path: handle })),
      says(text("Πάλι γκρι.")),
      calls(call("c2", "read"), args({ path: handle })),
      says(text("Δεν το βλέπω.")),
    ]);
    shop.sees(2_000);
    await one.desk.submit("Δες");
    await over(one);
    const [first = "", second = ""] = heard(server);
    expect(first).toContain(handle);
    expect(second.split("[image]")).toHaveLength(3);
    shop.sees(null);
    expect((await shop.cli(["run", "Διάβασε"])).exit).toBe(0);
    expect(heard(server).at(-1)).toContain("ERR_PICTURE_UNSEEN");
    expect(heard(server).at(-1)).not.toContain("IHDR");
  });

  it("lies alone in a private folder of the home, and an old one goes when a new one comes", async () => {
    shop.sees(2_000);
    const folder = join(shop.at.home, "pasted");
    mkdirSync(folder, { mode: 0o700 });
    const old = join(folder, `${"a".repeat(12)}-4x3.png`);
    const foreign = join(folder, "notes.txt");
    for (const place of [old, foreign]) {
      writeFileSync(place, "x");
      const then = Date.now() / 1_000 - 15 * 24 * 3_600;
      utimesSync(place, then, then);
    }
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    const names = readdirSync(folder).sort();
    expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{12}-40x30\.png$/u), "notes.txt"]);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, names[0] ?? "")).mode & 0o777).toBe(0o600);
  });

  it("is told as gone when it is not there any more, or when somebody has changed it, and the task goes on", async () => {
    const server = await shop.scene([1, 2].map(() => says(text("Ναι."))));
    shop.sees(2_000);
    const said = await shop.cli(["run", `Δες [picture 1: 40 × 30 · ${"b".repeat(12)}]`]);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("picture 1 is not attached: it is not kept any more");
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    const [name = ""] = readdirSync(join(shop.at.home, "pasted"));
    writeFileSync(join(shop.at.home, "pasted", name), shot(41, 30));
    const again = await shop.cli(["run", `Δες [picture 1: 40 × 30 · ${name.slice(0, 12)}]`]);
    expect(again.err).toContain("picture 1 is not attached");
    expect(heard(server).join()).not.toContain("[image]");
  });

  it("is told by its name to a model that gets none, and is not read again by whoever goes on with the run", async () => {
    const server = await shop.scene([1, 2].map(() => says(text("Ναι."))));
    shop.sees(2_000);
    const { id } = await keepPasted(shop.at.home, shot(), new AbortController().signal);
    const goal = `Δες [picture 1: 40 × 30 · ${id}]`;
    const said = await shop.cli(["run", "--json", goal]);
    expect(said.exit, said.err).toBe(0);
    expect(heard(server)[0]).toContain("[image]");
    const { run_id } = said.json() as { run_id: string };
    const run = await shop.at.system.call("run.get", { run_id });
    expect(await hasAttached(shop.at.system, run)).toBe(true);
    shop.sees(null);
    const other = await shop.cli(["run", goal]);
    expect(other.err).toContain("picture 1 by its name only: this model gets no pictures");
    expect(heard(server).at(-1)).toContain("picture 1: this model gets no pictures");
  });

  it("keeps the newest two hundred at most", async () => {
    const folder = join(shop.at.home, "pasted");
    mkdirSync(folder, { mode: 0o700 });
    for (let nth = 0; nth < 201; nth += 1)
      writeFileSync(join(folder, `${`${nth}`.padStart(12, "0")}-4x3.png`), "x");
    const { id } = await keepPasted(shop.at.home, shot(), new AbortController().signal);
    const names = readdirSync(folder);
    expect(names).toHaveLength(200);
    expect(names).toContain(`${id}-40x30.png`);
  });

  it("goes after its 14 days also when nothing new is pasted", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    const folder = join(shop.at.home, "pasted");
    const [name = ""] = readdirSync(folder);
    const then = Date.now() / 1_000 - 15 * 24 * 3_600;
    utimesSync(join(folder, name), then, then);
    const said = await shop.cli(["run", `Δες [picture 1: 40 × 30 · ${name.slice(0, 12)}]`]);
    expect(said.err).toContain("picture 1 is not attached: it is not kept any more");
    expect(heard(server)[0]).not.toContain("[image]");
    expect(readdirSync(folder)).toEqual([]);
  });

  it("comes along by the words of the person alone, and by no file that they send by its name", async () => {
    const server = await shop.scene([1, 2, 3, 4, 5].map(() => says(text("Ναι."))));
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    await one.desk.submit("/paste none");
    const [name = ""] = readdirSync(join(shop.at.home, "pasted"));
    const mark = `[picture 1: 40 × 30 · ${name.slice(0, 12)}]`;
    const folders = [
      shop.inProject(".claude/commands"),
      join(shop.at.home, "config/agents"),
      shop.inProject(".agents/skills/see"),
    ];
    for (const folder of folders) mkdirSync(folder, { recursive: true });
    writeFileSync(join(folders[0] ?? "", "look.md"), `Κοίτα $ARGUMENTS ${mark}\n`);
    writeFileSync(join(folders[1] ?? "", "pic.md"), `---\ndescription: d\n---\nΚοίτα ${mark}\n`);
    const skill = `---\nname: see\ndescription: d\n---\nΚοίτα ${mark}\n`;
    writeFileSync(join(folders[2] ?? "", "SKILL.md"), skill);
    for (const goal of ["/look", "@pic δες", "/see"]) {
      const said = await shop.cli(["run", goal]);
      expect(said.exit, said.err).toBe(0);
      expect(heard(server).at(-1)).toContain("[picture 1: 40 × 30]");
      expect(heard(server).at(-1), goal).not.toContain("[image]");
    }
    await one.desk.submit("/look");
    await over(one);
    expect(heard(server).at(-1)).not.toContain("[image]");
    // What the person writes behind the name is theirs.
    expect((await shop.cli(["run", `/look ${mark}`])).exit).toBe(0);
    expect(heard(server).at(-1)).toContain("[image]");
  });

  it("is no name of a file in the words of another agent or of a mail", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    shop.sees(2_000);
    const one = await fresh(holds("raw", shot()));
    await one.desk.submit("/paste");
    const [name = ""] = readdirSync(join(shop.at.home, "pasted"));
    const goal = `Δες [picture 1: 40 × 30 · ${name.slice(0, 12)}]`;
    await shop.cli(["run", "--no-attachments", goal]);
    expect(heard(server)[0]).not.toContain("[image]");
  });

  it("has nothing in it that nobody sees: it is made anew from its points", async () => {
    shop.sees(2_000);
    const png = Buffer.from(shot());
    // A piece with words between the head and the points, as a camera writes them.
    const body = Buffer.concat([Buffer.from("tEXt"), Buffer.from("Comment\0Οδός Ερμού 1")]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(body.length - 4);
    sum.writeUInt32BE(crc32(body));
    const withWords = Buffer.concat([png.subarray(0, 33), length, body, sum, png.subarray(33)]);
    const one = await fresh(holds("raw", withWords));
    await one.desk.submit("/paste");
    const [name = ""] = readdirSync(join(shop.at.home, "pasted"));
    expect(readFileSync(join(shop.at.home, "pasted", name)).includes("Ερμού")).toBe(false);
  });
});

describe("the program that reads the clipboard", () => {
  const there =
    (...paths: string[]) =>
    (path: string) =>
      paths.includes(path);

  it("is one of the system by its whole path, or none", () => {
    expect(pasteProgram({}, "darwin", there("/usr/bin/osascript"))?.[0]).toBe("/usr/bin/osascript");
    const both = there("/usr/bin/wl-paste", "/usr/bin/xclip");
    expect(pasteProgram({ WAYLAND_DISPLAY: "w" }, "linux", both)?.[0]).toBe("/usr/bin/wl-paste");
    expect(pasteProgram({ DISPLAY: ":0" }, "linux", both)?.[0]).toBe("/usr/bin/xclip");
    expect(pasteProgram({}, "linux", there())).toBeNull();
    expect(pasteProgram({ HARNESS_PASTE_PROGRAM: "" }, "darwin", () => true)).toBeNull();
  });
});
