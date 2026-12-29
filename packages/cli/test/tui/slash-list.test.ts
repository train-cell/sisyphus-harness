/** The list of commands that filters while the person types: `/` shows what fits, Tab or Enter takes one, and nothing is sent by the list itself (M1.9 f-terminal §1). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completionsOf, SLASH } from "../../src/tui/slash.ts";
import { closeScreens, type Opened, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

/** The names of one word: a name of two words is offered after its first word, not beside it. */
const ONE_WORD = SLASH.filter(({ name }) => !name.includes(" ")).length;

beforeEach(startClock);
afterEach(closeScreens);

/** The real table of commands, as the desk offers it, instead of the short list of the support. */
async function withTheTable(at: Opened): Promise<void> {
  // stands in: the list of names that the desk gives. Here it is the real table of commands, with no names of the project.
  at.desk.completions = async () => completionsOf([]);
  await at.screen.offer("/Users/example/project");
  await settle(100);
}

describe("the list of commands while the person types", () => {
  it("shows what fits after a slash, at most eight at a time, with the help of each one beside it", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.type("/");
    await settle(300);
    const { text } = at.terminal.screen;
    expect(text).toContain(`(1/${ONE_WORD})`);
    expect(text).toContain("the keys and the commands");
    expect(text).toContain("→ help");
    // Eight rows: the first eight names of the table, and none of the ninth.
    const rows = at.terminal.screen.lines.filter((line) => /^(→ | {2})[a-z]+ /.test(line));
    expect(rows).toHaveLength(8);
    expect(rows[0]).toMatch(/^→ help /);
  });

  it.each([40, 30])(
    "says at %i columns too what each one does, and takes the name alone",
    async (columns) => {
      const at = await opened(columns);
      await withTheTable(at);
      at.terminal.type("/");
      await settle(300);
      const { lines } = at.terminal.screen;
      const from = lines.findIndex((line) => line.includes("→ help"));
      expect(lines[from]).toMatch(/→ help · .*the keys/u);
      for (const line of lines.slice(from, from + 8))
        expect(line).toMatch(/^ *(?:→ )?[a-z]+ · \S/u);
      at.terminal.types("rev");
      await settle(300);
      at.terminal.type(KEY.tab);
      await settle(300);
      expect(at.terminal.screen.text).toContain("/review");
      expect(at.terminal.screen.text).not.toContain("review ·");
    },
  );

  it("goes on with the arrow keys beyond the eight that are shown", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.type("/");
    await settle(300);
    for (let step = 0; step < 8; step += 1) at.terminal.type(KEY.down);
    await settle(300);
    expect(at.terminal.screen.text).toContain(`(9/${ONE_WORD})`);
    expect(at.said).toEqual([]);
  });

  it("narrows with each letter, and never sends anything by itself", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.types("/rev");
    await settle(300);
    expect(at.terminal.screen.text).toContain("→ review");
    expect(at.terminal.screen.text).not.toContain("→ help");
    expect(at.said).toEqual([]);
  });

  it("takes one with Tab, and the list is gone then", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.types("/rev");
    await settle(300);
    at.terminal.type(KEY.tab);
    await settle(300);
    expect(at.terminal.screen.text).not.toContain("(1/");
    expect(at.terminal.screen.text).toContain("/review");
    expect(at.said).toEqual([]);
  });

  it("takes one with Enter without sending it, and a second Enter sends what stands in the line", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.types("/rev");
    await settle(300);
    at.terminal.type(KEY.enter);
    await settle(300);
    expect(at.said).toEqual([]);
    expect(at.terminal.screen.text).toContain("/review");
    at.terminal.type(KEY.enter);
    await settle(300);
    expect(at.said).toEqual(["submit /review"]);
  });

  it("sends with one Enter when the line already is the name that is offered", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.types("/help");
    await settle(300);
    at.terminal.type(KEY.enter);
    await settle(300);
    expect(at.said).toEqual(["submit /help"]);
  });

  it("is closed by Esc, and the line keeps what was typed", async () => {
    const at = await opened();
    await withTheTable(at);
    at.terminal.type("/");
    await settle(300);
    expect(at.terminal.screen.text).toContain("(1/");
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.terminal.screen.text).not.toContain("(1/");
    expect(at.terminal.screen.text).not.toContain("→ help");
    expect(at.said).toEqual([]);
  });
});
