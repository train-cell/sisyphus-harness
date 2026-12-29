/** What a run reads out of a message about one answer: the words of the person count, and not the ones of the model that its mark quotes. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { wantsChange } from "../src/work/checks.ts";
import { aboutAnswer } from "../src/work/reply.ts";
import { needsYes, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const ANSWER = "I have fixed the bug of the login in src/gone.ts and tested it";

describe("a message about one answer", () => {
  it("is a question when the person has asked one", async () => {
    await shop.scene([needsYes(), says(text("Τίποτα."))]);
    const ran = await shop.cli(["run", aboutAnswer("Και το a.txt;", ANSWER, 1)]);
    expect(ran.err).toContain("one question of this run had no answer");
    // A task that was to change something and has changed nothing ends with 3.
    expect(ran.exit, ran.err).toBe(0);
    const { routes } = (await shop.cli(["inspect", "last", "--json"])).json() as {
      routes: { decision: { task_class: string; language: string } }[];
    };
    expect(routes[0]?.decision).toMatchObject({
      ...{ task_class: "question", language: "el" },
    });
  });

  it("is a question also for the tests that were red before, whatever the answer says", async () => {
    await shop.scene([says(text("Ένα μικρό project."))]);
    writeFileSync(shop.inProject("Makefile"), "test:\n\tfalse\n");
    const asked = aboutAnswer("Και το a.txt;", ANSWER, 1);
    const ran = await shop.cli(["run", asked, "--mode", "accept-edits", "--json"]);
    expect(ran.exit, ran.err).toBe(0);
    expect(ran.json()).toMatchObject({ checks: [{ check_id: "tests", outcome: "skipped" }] });
    expect(wantsChange(aboutAnswer("Διόρθωσέ το", "Τι κάνει αυτό;", 1))).toBe(true);
    // An order in the answer that is meant is none of the person.
    expect(wantsChange(aboutAnswer("Γιατί;", "Why does it fail? Fix it.", 1))).toBe(false);
  });

  it("names no file that only the answer names", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const own = await shop.cli(["run", "--mode", "plan", "Σχεδίασε το src/own.ts"]);
    expect(own.err).toContain("the goal names what is not in the project: src/own.ts");
    const ran = await shop.cli(["run", "--mode", "plan", aboutAnswer("Σχεδίασέ το", ANSWER, 1)]);
    expect(ran.exit, ran.err).toBe(0);
    expect(ran.err).not.toContain("the goal names what is not in the project");
  });
});
