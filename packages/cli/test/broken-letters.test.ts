/**
 * Words of the person that are not UTF-8, such as an older Greek text or one of Windows (H12). They came through as question marks, and a task began with words
 * that nobody has written. Each way in refuses them now and says how to make them readable. The program is the real one.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { lettersIn } from "../src/io.ts";
import { Workshop } from "./support/workshop.ts";

/** «καλημέρα» as a Greek computer has written it before UTF-8. */
const OLDER = Buffer.from([0xea, 0xe1, 0xeb, 0xe7, 0xec, 0xdd, 0xf1, 0xe1]);
/** The same word as an editor of Windows writes it, with its mark. A Latin letter has an empty byte there, as a picture has. */
const WIDE = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("καλημέρα ok", "utf16le")]);
/** The end of a file, cut inside its first letter as `tail -c` does it. */
const CUT = Buffer.from("καλημέρα κόσμε").subarray(1);
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const inOne = (all: string) => all.replace(/\s+/g, " ");

describe("words that are not UTF-8", () => {
  it("are no goal and no message through a pipe: the reason and the way are said, and nothing is begun", async () => {
    const model = await shop.scene([says(text("Ναι."))]);
    for (const words of [
      ["run", "-"],
      ["run", "Διόρθωσε αυτό", "-"],
      ["tell", "last", "-"],
    ]) {
      const said = await shop.cli(words, { input: OLDER });
      expect(said.exit, said.err).toBe(2);
      expect(inOne(said.err)).toContain("what came through the pipe has letters that are no UTF-8");
      expect(inOne(said.err)).toContain("iconv -f WINDOWS-1253 -t UTF-8");
    }
    expect(model.player.requests).toEqual([]);
    expect((await shop.at.system.call("run.list", { limit: 5 })).runs).toEqual([]);
  });

  it("are no list of tasks and no form of an answer", async () => {
    const model = await shop.scene([says(text("Ναι."))]);
    writeFileSync(shop.inProject("tasks.txt"), OLDER);
    writeFileSync(
      shop.inProject("form.json"),
      Buffer.concat([Buffer.from('{"type":"object","title":"'), OLDER, Buffer.from('"}')]),
    );
    const batch = await shop.cli(["run", "--batch", "tasks.txt"]);
    expect([batch.exit, inOne(batch.err)]).toEqual([
      2,
      expect.stringContaining("the file of --batch has letters that are no UTF-8"),
    ]);
    const form = await shop.cli(["run", "--schema", "form.json", "Πες κάτι"]);
    expect([form.exit, inOne(form.err)]).toEqual([
      2,
      expect.stringContaining("the file of --schema, form.json, has letters that are no UTF-8"),
    ]);
    expect(model.player.requests).toEqual([]);
  });

  it("in a file that a task names are no beginning either, and a picture beside it is none of them", async () => {
    const model = await shop.scene([says(text("Ναι."))]);
    writeFileSync(shop.inProject("old.txt"), OLDER);
    writeFileSync(shop.inProject("wide.txt"), WIDE);
    writeFileSync(shop.inProject("pic.bin"), Buffer.from([0, 255, 0, 1]));
    // Only its end says that it is no text at all.
    writeFileSync(
      shop.inProject("late.bin"),
      Buffer.concat([Buffer.alloc(5_000, 0xe1), Buffer.from([0])]),
    );
    for (const [name, from] of [
      ["old.txt", "WINDOWS-1253"],
      ["wide.txt", "UTF-16"],
    ]) {
      const said = await shop.cli(["run", `Δες το @${name}`]);
      expect(said.exit, said.err).toBe(2);
      expect(inOne(said.err)).toContain(`${name} has letters that are no UTF-8`);
      expect(inOne(said.err)).toContain(`iconv -f ${from} -t UTF-8`);
      // Its run is in the record, and a task about the file itself has a way too.
      expect(inOne(said.err)).toContain("no model was asked");
      expect(inOne(said.err)).toContain("write its name without the @");
    }
    writeFileSync(shop.inProject("cut.log"), CUT);
    const cut = await shop.cli(["run", "Δες το @cut.log"]);
    expect(inOne(cut.err)).toContain(
      "Its other letters are UTF-8, and the first broken one is at byte 1,",
    );
    expect(model.player.requests).toEqual([]);
    expect((await shop.cli(["run", "Δες το @pic.bin και το @late.bin"])).exit).toBe(0);
  });

  it("in a file that the model reads are told to it with the way out", async () => {
    const model = await shop.scene([
      calls(call("r", "read"), args({ path: "old.txt" })),
      says(text("Ναι.")),
    ]);
    writeFileSync(shop.inProject("old.txt"), OLDER);
    expect((await shop.cli(["run", "Δες το παλιό"])).exit).toBe(0);
    const heard = JSON.stringify(model.player.requests);
    expect(heard).toContain("this file has letters that are no UTF-8");
    expect(heard).toContain("iconv -f WINDOWS-1253 -t UTF-8");
  });

  it("are read right when a mark at the beginning says what they are", async () => {
    const model = await shop.scene([says(text("Ναι.")), says(text("Ναι."))]);
    const marked = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("καλημέρα")]);
    for (const input of [WIDE, marked])
      expect((await shop.cli(["run", "Τι λέει;", "-"], { input })).exit).toBe(0);
    const heard = model.player.requests.map((one) => JSON.stringify(one));
    expect(heard).toHaveLength(2);
    for (const one of heard) expect(one).toMatch(/[^\ufeff]καλημέρα/u);
  });

  it("can be read after the command that is named", () => {
    const why = (bytes: Buffer): string => {
      try {
        return lettersIn(bytes, "it");
      } catch (error) {
        return (error as Error).message;
      }
    };
    const after = (input: Buffer): string => {
      const [, words = ""] = /iconv (.+) OLD > NEW/u.exec(why(input)) ?? [];
      return why(spawnSync("iconv", words.split(" "), { input }).stdout);
    };
    expect(after(OLDER)).toBe("καλημέρα");
    // Each of the two Greek tables has another sign where the other one has Ά, and iconv takes both.
    const rest = [0xeb, 0xf6, 0xe1];
    expect(after(Buffer.from([0xa2, ...rest]))).toBe("Άλφα");
    expect(after(Buffer.from([0xb6, ...rest]))).toBe("Άλφα");
    // One broken letter in a text of today: every other one stays what it is.
    expect(after(CUT)).toBe("αλημέρα κόσμε");
    const own = Buffer.concat([Buffer.from("α\ufffdβ"), Buffer.from([0xe1]), Buffer.from("γδε")]);
    expect(why(own)).toContain("the first broken one is at byte 8,");
    expect(after(own)).toBe("α\ufffdβγδε");
    // Half a letter at the end of a text with a mark is no text either.
    expect(why(WIDE.subarray(0, 5))).toContain("letters that are no UTF-8");
    expect(why(Buffer.from("καλημέρα 🦉"))).toBe("καλημέρα 🦉");
  });
});
