/** The title of the terminal: the project, and whether the task works, waits for an answer or is done. Taken back at the end (M1.9 f-terminal §5). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ask,
  closeScreens,
  HERE,
  type Opened,
  opened,
  settle,
  startClock,
} from "./support/screen.ts";

beforeEach(startClock);
afterEach(closeScreens);

/** OSC 2 with its text, and the bell that ends it. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape and the bell are what this sequence is made of
const TITLE_SEQUENCE = /\u001b\]2;([^\u0007]*)\u0007/g;
/** Every title that went to the terminal, in order. */
const titlesOf = (at: Opened): string[] =>
  [...at.terminal.screen.raw.matchAll(TITLE_SEQUENCE)].map(([, text]) => text ?? "");
const lastTitle = (at: Opened): string | undefined => titlesOf(at).at(-1);
const PUSH = "\u001b[22;2t";
const POP = "\u001b[23;2t";

describe("the title of the terminal", () => {
  it("is the project alone while no task has begun in this conversation", async () => {
    const at = await opened();
    expect(lastTitle(at)).toBe("έργο");
  });

  it("says that a task works, then that it waits for an answer, and then that it is done", async () => {
    const at = await opened();
    at.desk.task = HERE;
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: 128_000 });
    at.screen.changed();
    await settle(50);
    expect(lastTitle(at)).toBe("έργο · works");
    const answers = ask(at);
    await settle(100);
    expect(lastTitle(at)).toBe("έργο · waits for you");
    // An answer needs a moment of reading first, as for every question of the screen.
    await settle(3_000);
    at.terminal.type("n");
    await settle(200);
    expect(answers).toEqual([false]);
    at.desk.task = null;
    at.screen.changed();
    await settle(50);
    expect(lastTitle(at)).toBe("έργο · done");
  });

  it("is written only when it changes", async () => {
    const at = await opened();
    at.screen.changed();
    await settle(50);
    const once = titlesOf(at).length;
    at.screen.changed();
    await settle(50);
    at.screen.changed();
    await settle(50);
    expect(titlesOf(at)).toHaveLength(once);
  });

  it("is put aside at the start and taken back at the end, so the shell has its own again", async () => {
    const at = await opened();
    expect(at.terminal.screen.raw.split(PUSH)).toHaveLength(2);
    at.screen.stop();
    expect(at.terminal.screen.raw.endsWith(POP)).toBe(true);
    expect(at.terminal.screen.raw.split(POP)).toHaveLength(2);
  });

  it("has no sign of control and no sign that turns a text, whatever the name of the project is", async () => {
    const at = await opened();
    const place = at.desk.place;
    if (place === null) throw new Error("the desk has a place in this test");
    Object.assign(at.desk, { place: { ...place, project: "έργο\u001b]0;x\u0007\u202e" } });
    at.screen.changed();
    await settle(50);
    const titles = titlesOf(at);
    expect(titles.at(-1)).toBe("έργο]0;x");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the signs that must not be there
    for (const text of titles) expect(text).not.toMatch(/[\u0000-\u001f\u007f\u202e]/u);
  });

  it("is not written at all when terminal.json says no", async () => {
    const at = await opened(80, 24, { title: false });
    at.desk.task = HERE;
    at.screen.changed();
    await settle(50);
    expect(titlesOf(at)).toEqual([]);
    expect(at.terminal.screen.raw).not.toContain(PUSH);
  });

  it("says the same words in Greek when the person's language is Greek", async () => {
    const at = await opened(80, 24, { language: "el" });
    at.desk.task = HERE;
    at.screen.changed();
    await settle(50);
    expect(lastTitle(at)).toBe("έργο · δουλεύει");
  });
});
