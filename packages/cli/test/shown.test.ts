/** What a person types to change the steps that they have shown (plan §9.2), as an edit of the draft. */
import type { Draft } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { partsIn, typedIn } from "../src/work/shown.ts";

const step = (id: string) => ({ id, text: "Click it.", field: null, by_person: false });
const draft: Draft = {
  ...{ recording_id: "rec-1", language: "en", title: null, name: null, triggers: [], apps: [] },
  steps: [step("s4"), step("s2"), step("s9")],
  ...{ inputs: [], result: null, check: null, replaces: null, beside: [] },
  questions: [
    { id: "q7", about: "typed", step: "s2", text: "What goes in?" },
    { id: "q8", about: "cut", step: null, text: "How does it end?" },
  ],
};
const typed = (line: string, like: readonly string[] = []) => typedIn(line, draft, like);

describe("a line of the person", () => {
  // The numbers are the places on the screen, and never the names that the draft has for its steps.
  it.each([
    ["2 Πάτα το κουμπί «Νέο».", { edit: "reword", step: "s2", text: "Πάτα το κουμπί «Νέο»." }],
    ["2. Press it", { edit: "reword", step: "s2", text: "Press it" }],
    ["-3", { edit: "remove", step: "s9" }],
    ["− 1", { edit: "remove", step: "s4" }],
    ["3 > 1", { edit: "move", step: "s9", to: 1 }],
    ["+0 Open the lid", { edit: "add", after: null, text: "Open the lid" }],
    ["+2 Close it", { edit: "add", after: "s2", text: "Close it" }],
    ["1 = {πελάτης}", { edit: "input", step: "s4", name: "πελάτης" }],
    ['1 = "Weekly 2026"', { edit: "fixed", step: "s4", text: "Weekly 2026" }],
    ["1 = Weekly 2026", { edit: "fixed", step: "s4", text: "Weekly 2026" }],
    ["{old} = {new}", { edit: "rename", input: "old", name: "new" }],
    ["W09 = {week}", { edit: "value", text: "W09", name: "week" }],
    ["title Send the bill", { edit: "describe", title: "Send the bill" }],
    ["Τίτλος Στείλε τιμολόγιο", { edit: "describe", title: "Στείλε τιμολόγιο" }],
    ["ok 1", { edit: "keep", question: "q7" }],
    ["οκ 2", { edit: "keep", question: "q8" }],
    ["update skill.shown-1", { edit: "update", skill: "skill.shown-1" }],
    ["ανανέωση skill.shown-1", { edit: "update", skill: "skill.shown-1" }],
  ])("is an edit: %s", (line, edit) => {
    expect(typed(line)).toEqual({ is: "edit", edit });
  });

  it.each([
    ["y", "yes"],
    ["ναι", "yes"],
    ["ν", "yes"],
    ["n", "no"],
    ["ΟΧΙ", "no"],
    ["ο", "no"],
    ["?", "help"],
    ["", "unknown"],
    ["nothing", "unknown"],
    ["4 There is no such step", "unknown"],
    ["-4", "unknown"],
    ["0 The first", "unknown"],
    ["ok 3", "unknown"],
    // Nothing like it was found, so there is nothing to be new beside.
    ["new", "unknown"],
  ])("means what it says and nothing else: %s", (line, is) => {
    expect(typed(line)).toEqual({ is });
  });

  it("says the end in words, and that it is a new one beside those that were found", () => {
    expect(typed("end The file is there")).toEqual({ is: "end", result: "The file is there" });
    expect(typed("τέλος Έφυγε")).toEqual({ is: "end", result: "Έφυγε" });
    const edit = { edit: "beside", skills: ["skill.a", "skill.b"] };
    expect(typed("νέα", ["skill.a", "skill.b"])).toEqual({ is: "edit", edit });
  });
});

it("the groups of steps that belong together are numbers that stand on the screen", () => {
  expect(partsIn("1, 3", 3)).toEqual([1, 3]);
  expect(partsIn("2 2", 3)).toEqual([2]);
  for (const line of ["", "4", "0", "1.5", "one"]) expect(partsIn(line, 3)).toBeNull();
});
