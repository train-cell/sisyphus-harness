/** The marks of a model's answer on the phone: Markdown becomes what WhatsApp shows, and code stays as it is. */
import { describe, expect, it } from "vitest";
import { forPhone } from "../../src/whatsapp/marks.ts";
import { taskText } from "../../src/whatsapp/task.ts";
import { say } from "../../src/whatsapp/words.ts";

describe("the marks of an answer on the phone", () => {
  it("bold, a heading, words with a line through them and a link are written as WhatsApp shows them", () => {
    expect(forPhone("Το **πρώτο** και το **δεύτερο μέρος**.")).toBe(
      "Το *πρώτο* και το *δεύτερο μέρος*.",
    );
    expect(forPhone("## Τι άλλαξε\nτρία **αρχεία**")).toBe("*Τι άλλαξε*\nτρία *αρχεία*");
    expect(forPhone("# The **whole** of it #")).toBe("*The whole of it*");
    expect(forPhone("~~old~~ new")).toBe("~old~ new");
    expect(forPhone("see [the guide](https://example.org/a_b) now")).toBe(
      "see the guide (https://example.org/a_b) now",
    );
  });

  it("code is never changed, in a line, in a block and in a block without an end", () => {
    for (const text of [
      "run `a ** b ** c` now",
      "```py\n# a heading?\nx = 2 ** 3 ** 1\n```",
      "```\n**not bold**",
    ])
      expect(forPhone(text)).toBe(text);
    expect(forPhone("**a** `**b**` **c**")).toBe("*a* `**b**` *c*");
  });

  it("signs that are no marks stay: a sum, a name with two lines, a number behind a hash and a list", () => {
    for (const text of [
      ...["2 ** 3 ** 1", "#12 is open", "- one\n- two", "a * b", "f(**kwargs)"],
      "call __init__ first",
    ])
      expect(forPhone(text)).toBe(text);
  });

  it("the answer to a task has the marks of the phone, and without a copy of the project it names no branch", () => {
    const done = {
      ...{ state: "succeeded", summary: "**Έτοιμο**", checks: null, branch: null, diff: "" },
      reference: "review run-1",
    };
    const answer = taskText(done, "el");
    expect(answer).toContain("*Έτοιμο*");
    expect(answer).not.toContain("**");
    expect(answer.startsWith(`${say("task_done_plain", "el")}\n`)).toBe(true);
    const branch = { name: "b/1", files: 1, added: 2, removed: 0 };
    expect(taskText({ ...done, branch }, "el")).toContain(say("task_done", "el"));
  });
});
