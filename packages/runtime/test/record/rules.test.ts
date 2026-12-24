/** The rules that every skill of the harness is held to (decisions D24 and D26), asked of the program that has them. */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryRules } from "../../src/record/memory.ts";
import { python, ROOT } from "./support.ts";

const rules = new MemoryRules(python);
const skill = (body: string, name = "send-invoice"): string =>
  `---\nname: ${JSON.stringify(name)}\ndescription: "Sends an invoice."\n---\n# Invoice\n\n${body}\n`;

describe("the rules for a skill", () => {
  it("find nothing in ordinary steps, in Greek and English", async () => {
    const pieces = ["Πάτα το κουμπί «Αποστολή».", "Save the file `~/out/{client}.pdf`."];
    const found = await rules.look(skill(pieces.join("\n"), "στείλε-τιμολόγιο"), pieces);
    expect(found).toEqual({ faults: [], private: [[], []] });
  });

  it("name the kind of a private thing and the piece that has it, and not the thing", async () => {
    const mail = ["somebody", "example.com"].join("@");
    const pieces = [
      "Click “Save”.",
      `Go to the window “Inbox - ${mail}”.`,
      "Άνοιξε το αρχείο `/Users/example/a.txt`.",
      "Κάλεσε στο 210 555 0100.",
    ];
    const found = await rules.look(skill(pieces.join("\n")), pieces);
    expect(found.private.map((kinds) => kinds.length)).toEqual([0, 1, 1, 1]);
    expect(found.private[1]).toEqual(["a mail address"]);
    expect(found.faults).toHaveLength(1);
    expect(JSON.stringify(found)).not.toContain(mail);
  });

  it("know the words that the person calls private, a Greek name also in another case", async () => {
    const strict = new MemoryRules(python, ["Παράδειγμας"]);
    const piece = "Πάτα τη γραμμή «Παράδειγμα».";
    expect((await strict.look(skill(piece), [piece])).private[0]).toHaveLength(1);
    expect((await rules.look(skill(piece), [piece])).private[0]).toEqual([]);
  });

  it("refuse what no reader of skills would take, and what is too long", async () => {
    expect((await rules.look("# no header\n", [])).faults).toHaveLength(1);
    const long = await rules.look(skill("Πάτα το κουμπί. ".repeat(400)), []);
    expect(long.faults).toEqual([expect.stringContaining("3000 tokens")]);
  });

  it("are not passed when nobody could look", async () => {
    const gone = [
      { command: join(ROOT, "no-such-python"), args: [], cwd: ROOT },
      { command: process.execPath, args: ["-e", "process.exit(3)"], cwd: ROOT },
      { command: process.execPath, args: ["-e", "console.log('{}')"], cwd: ROOT },
      { command: process.execPath, args: ["-e", "console.log('no json')"], cwd: ROOT },
    ];
    for (const program of gone) {
      const looked = new MemoryRules(program).look(skill("Go."), []);
      await expect(looked).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    }
  });
});
