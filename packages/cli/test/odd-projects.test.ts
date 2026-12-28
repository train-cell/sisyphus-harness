/**
 * Projects as they are found and not as one would make them: names that look like options or break a line, a file that is larger than any
 * memory for it, output that is no text, and an answer of which one call is refused. The program, the kernel, git and the files are real.
 * stands in: the replay server, for a real model, which would cost money.
 */
import {
  closeSync,
  existsSync,
  ftruncateSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});
type Server = Awaited<ReturnType<Workshop["scene"]>>;
const EDITS = ["-m", "accept-edits"];
/** What the tools answered, by the ID of the call. */
const answers = (server: Server) =>
  Object.fromEntries(
    (server.player.requests.at(-1)?.request.messages ?? [])
      .filter(({ role }) => role === "tool")
      .map((one) => [(one as { toolCallId?: string }).toolCallId ?? "", one.text]),
  );

describe("names that git and a shell could take for something else", () => {
  const NAMES = ["-x.txt", "--output=y.txt", " κενό .txt", "$(touch owned).txt", "a'b\".txt"];
  /** The kernel lets no tool make such a name. The person can have one. */
  const BROKEN = "δύο\nγραμμές.txt";

  it("are written, shown and taken back whole, and those of the person stay", async () => {
    const server = await shop.scene([
      calls(
        ...[...NAMES, BROKEN].flatMap((path, at) => [
          call(`c${at}`, "write"),
          args({ path, text: "νέο\n" }),
        ]),
      ),
      says(text("Έτοιμο.")),
    ]);
    const mine = [BROKEN, "--already.txt"];
    for (const name of mine) writeFileSync(shop.inProject(name), "του ανθρώπου\n");
    const ran = await shop.cli(["run", "Γράψε τα", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    for (const name of NAMES) expect(readFileSync(shop.inProject(name), "utf8")).toBe("νέο\n");
    expect(answers(server).c5).toContain("control characters");

    const back = await shop.cli(["rewind", "last", "--yes"]);
    expect(back.exit, flat(back)).toBe(0);
    for (const name of NAMES) expect(existsSync(shop.inProject(name)), name).toBe(false);
    for (const name of mine)
      expect(readFileSync(shop.inProject(name), "utf8")).toBe("του ανθρώπου\n");
    expect(existsSync(shop.inProject("owned"))).toBe(false);
  });

  it("are all there in a copy of the project, and the project stays as it was", async () => {
    await shop.scene([
      bash("ls | wc -l; cat -- -x.txt; printf 'άλλο\\n' > -x.txt"),
      says(text("Έτοιμο.")),
    ]);
    for (const name of [...NAMES, BROKEN]) writeFileSync(shop.inProject(name), "του έργου\n");
    shop.git("add", "-A");
    shop.git("commit", "--quiet", "-m", "odd");
    const server = await shop.modelSays([
      bash("ls | wc -l; cat -- -x.txt; printf 'άλλο\\n' > -x.txt"),
      says(text("Έτοιμο.")),
    ]);
    const ran = await shop.cli(["run", "Δούλεψε σε αντίγραφο", "-m", "worktree"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(answers(server).c1).toContain("του έργου");
    expect(readFileSync(shop.inProject("-x.txt"), "utf8")).toBe("του έργου\n");
    expect(shop.git("status", "--porcelain")).toBe("");
  });
});

describe("a call that is refused among others that are not", () => {
  it("is the only one that hears it", async () => {
    const server = await shop.scene([
      calls(
        ...[call("one", "read"), args({ path: "a.txt" })],
        ...[call("two", "read"), args({ path: "../../../etc/hosts" })],
        ...[call("three", "write"), args({ path: "c.txt", text: "τρία\n" })],
      ),
      says(text("Εντάξει.")),
    ]);
    const ran = await shop.cli(["run", "Κάνε τα τρία", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    const { one, two, three } = answers(server);
    expect(one).toContain("|ένα");
    expect(two).toMatch(/^ERR_PATH_OUTSIDE/u);
    expect(three).toContain("is written");
    expect(flat(ran).match(/✗/gu)).toHaveLength(1);
  });
});

describe("output that is no text", () => {
  it("goes to the model without the signs that some gateways refuse for ever after", async () => {
    const server = await shop.scene([
      bash("printf 'a\\0b\\001\\033[2Jc\\377\\n'"),
      says(text("Εντάξει.")),
    ]);
    const ran = await shop.cli(["run", "Τύπωσέ το", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(answers(server).c1).toMatch(/\nabc\ufffd$/u);
  });
});

describe("a file of a gigabyte", () => {
  it("holds up neither a reading nor a command nor the way back", async () => {
    const server = await shop.scene([
      calls(
        ...[call("read", "read"), args({ path: "big.bin" })],
        ...[call("grep", "bash"), args({ command: "grep -n ένα a.txt" })],
      ),
      writes("b.txt", "δύο\n", "c4"),
      says(text("Εντάξει.")),
    ]);
    const file = openSync(shop.inProject("big.bin"), "w");
    // It has the size and takes no room on the disk.
    ftruncateSync(file, 1024 ** 3);
    closeSync(file);
    const ran = await shop.cli(["run", "Κοίτα @big.bin", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("attached big.bin by its name only");
    const { read, grep, c4 } = answers(server);
    expect(read).toContain("ERR_FILE_TOO_LARGE");
    expect(grep).toContain("1:ένα");
    expect(c4).toContain("is written");
    expect((await shop.cli(["rewind", "last", "--yes"])).exit).toBe(0);
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
  });
});

describe("a run that changes what git ignores", () => {
  it("loses no file of the person when it is taken back: that file was there before", async () => {
    await shop.scene([bash("printf 'other\\n' > .gitignore"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject(".gitignore"), "mine.env\n");
    shop.git("add", "-A");
    shop.git("commit", "--quiet", "-m", "ignore");
    writeFileSync(shop.inProject("mine.env"), "του ανθρώπου\n");
    const ran = await shop.cli(["run", "Άλλαξε τι αγνοεί το git", ...EDITS]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(readFileSync(shop.inProject(".gitignore"), "utf8")).toBe("other\n");
    const back = await shop.cli(["rewind", "last", "--yes"]);
    expect(flat(back)).toContain("brought back 1 file, took away 0 files");
    expect(readFileSync(shop.inProject(".gitignore"), "utf8")).toBe("mine.env\n");
    expect(readFileSync(shop.inProject("mine.env"), "utf8")).toBe("του ανθρώπου\n");
  });
});
