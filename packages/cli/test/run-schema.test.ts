/** `run --schema FILE` (plan H12): the last answer is JSON that fits, for a program that reads it. Our own validator says whether it does. */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { formText } from "../src/show/form.ts";
import { formOf } from "../src/work/answer-schema.ts";
import { killedAtWork } from "./support/cut-off.ts";
import { many } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const FORM = {
  type: "object",
  properties: { files: { type: "array", items: { type: "string" } }, count: { type: "integer" } },
  required: ["files", "count"],
  additionalProperties: false,
};
const schema = (value: unknown, name = "form.json") => {
  writeFileSync(shop.inProject(name), typeof value === "string" ? value : JSON.stringify(value));
  return ["--schema", name];
};
const inOne = (all: string) => all.replace(/\s+/g, " ");
const RIGHT = '{"files": ["a.txt"], "count": 1}';

describe("run --schema", () => {
  it("shows the schema to the model, and gives the answer that fits to the program", async () => {
    const server = await shop.scene([says(text(RIGHT)), says(text("Χωρίς μορφή."))]);
    const said = await shop.cli([
      "run",
      "Ποια αρχεία υπάρχουν;",
      ...schema(FORM),
      "--answer",
      "out.json",
      "--json",
    ]);
    expect(said.exit, said.err).toBe(0);
    expect(JSON.parse((said.json() as { answer: string }).answer)).toEqual(JSON.parse(RIGHT));
    expect(JSON.parse(readFileSync(shop.inProject("out.json"), "utf8"))).toEqual(JSON.parse(RIGHT));
    const [first] = server.player.requests;
    expect(JSON.stringify(first?.request)).toContain("fits this JSON Schema");
    // The next run has not asked for it, so nothing of it is left.
    await shop.cli(["run", "Και τώρα;", "--continue"]);
    const next = server.player.requests[1]?.request.messages ?? [];
    expect(next.length).toBeGreaterThan(1);
    expect(JSON.stringify(next.filter(({ role }) => role === "system"))).not.toContain(
      "JSON Schema",
    );
  });

  it("asks twice more with the reason, and ends with 1 when the answer still does not fit", async () => {
    const server = await shop.scene([
      says(text("Ένα αρχείο.")),
      says(text('```json\n{"files": []}\n```')),
      says(text('{"files": [1], "more": true}')),
      says(text(RIGHT)),
    ]);
    const said = await shop.cli(["run", "Ποια αρχεία υπάρχουν;", ...schema(FORM)]);
    expect(said.exit).toBe(1);
    expect(server.player.requests).toHaveLength(3);
    const shown = inOne(`${said.out} ${said.err}`);
    expect(shown).toContain("so it is asked for again (1/2)");
    expect(shown).toContain("so it is asked for again (2/2)");
    expect(shown).toContain("answer misfit");
    const last = JSON.stringify(server.player.requests[2]?.request);
    expect(last).toContain("is not one JSON value");
  });

  it("names the place that is wrong, in the words of an answer", async () => {
    const server = await shop.scene([
      says(text('{"files": [1], "more": true}')),
      says(text(RIGHT)),
    ]);
    expect((await shop.cli(["run", "Ποια;", ...schema(FORM)])).exit).toBe(0);
    const again = JSON.stringify(server.player.requests[1]?.request);
    expect(again).toContain("count: is missing");
    expect(again).toContain("files[0]: must be string");
    expect(again).toContain("more: is not a known member");
  });

  it("stays with a run that another program goes on with", async () => {
    await shop.scene([says(text("Κανείς δεν ρώτησε."))]);
    const id = await killedAtWork(shop, "Ποια αρχεία;", undefined, schema(FORM));
    const server = await shop.modelSays([says(text("Ένα.")), says(text(RIGHT))]);
    const on = await shop.cli(["resume", id]);
    expect(on.exit, on.screen).toBe(0);
    expect(server.player.requests.length).toBeGreaterThanOrEqual(2);
  });

  it("refuses what is no schema, and several agents, before anything begins", async () => {
    const server = await shop.scene([says(text(RIGHT))]);
    const refused = async (words: readonly string[], why: string) => {
      const said = await shop.cli(["run", "Ποια;", ...words]);
      expect([said.exit, inOne(said.err).includes(why)], said.err).toEqual([2, true]);
    };
    await refused(["--schema", "no-such.json"], "there is no such file");
    await refused(schema("{"), "it is no JSON");
    await refused(schema({ type: "array" }), "no object");
    await refused(
      schema({ type: "object", properties: { a: { type: "texts" } } }),
      "type in its schema",
    );
    await refused(schema({ type: "object", title: "α".repeat(9_000) }), "larger than 16 KiB");
    await refused([...schema(FORM), "--plan-first"], "goes with one agent");
    expect(server.player.requests).toHaveLength(0);
  });

  it("says which words of a schema nobody checks", async () => {
    await shop.scene([says(text('{"format": "x"}'))]);
    const form = {
      type: "object",
      properties: { format: { type: "string" }, day: { format: "date", multipleOf: 2 } },
    };
    const said = await shop.cli(["run", "Ποια;", ...schema(form)]);
    expect([
      said.exit,
      inOne(said.err).includes("not checked in --schema: format, multipleOf"),
    ]).toEqual([0, true]);
  });

  it("measures a pattern, and one that would need hours fits nothing after a moment", async () => {
    const names = (pattern: string) => ({
      type: "object",
      properties: { ids: { type: "array", items: { anyOf: [{ pattern }, { type: "null" }] } } },
    });
    const server = await shop.scene([
      says(text('{"ids": ["ABC-1", "abc"]}')),
      says(text('{"ids": ["ABC-1", null]}')),
      ...many(says(text(`{"ids": ["${"a".repeat(60)}b"]}`)), 3),
    ]);
    const said = await shop.cli(["run", "Ποια;", ...schema(names("^[A-Z]{3}-\\d+$"))]);
    expect([said.exit, said.err.includes("not checked")], said.err).toEqual([0, false]);
    expect(JSON.stringify(server.player.requests[1]?.request)).toContain(
      "ids[1]: fits none of the allowed forms",
    );
    const slow = { type: "object", properties: { ids: { items: { pattern: "^(a+)+$" } } } };
    const hopeless = await shop.cli(["run", "Ποια;", ...schema(slow)]);
    expect(hopeless.exit).toBe(1);
    expect(inOne(`${hopeless.out} ${hopeless.err}`)).toContain(
      "ids[0]: has a pattern that needs too long",
    );
  });

  it("gives all patterns of one answer a second together, and names the one that does not fit", () => {
    const form = formOf({
      type: "object",
      properties: {
        id: { pattern: "^[α-ω]+$" },
        all: { items: { anyOf: [{ pattern: "^(a+)+$" }, { type: "string" }] } },
      },
    });
    const all = many(`${"a".repeat(60)}b`, 200);
    const began = performance.now();
    expect(form.problemIn(JSON.stringify({ all, id: "άλφα" }))).toBe(
      "id: has a pattern that needs too long",
    );
    expect(performance.now() - began).toBeLessThan(10_000);
    // The next answer has its own second.
    expect(form.problemIn('{"id": "Ω"}')).toBe("id: does not fit the pattern ^[α-ω]+$");
    expect(form.problemIn('{"id": "ω", "all": []}')).toBeNull();
  });

  it("refuses a pattern that nobody can read, before anything begins", async () => {
    const server = await shop.scene([says(text(RIGHT))]);
    const said = await shop.cli([
      "run",
      "Ποια;",
      ...schema({ type: "object", properties: { id: { pattern: "([a-z" } } }),
    ]);
    expect([said.exit, inOne(said.err).includes("a pattern that cannot be read: ([a-z")]).toEqual([
      ...[2, true],
    ]);
    expect(server.player.requests).toHaveLength(0);
  });

  it("speaks Greek, and shows no sign that the model has hidden in a name", () => {
    const said = formText({ round: 1, most: 2, problem: "a\u202eb: is not a known member" }, "el");
    expect(said).toContain("ζητιέται ξανά (1/2)");
    expect(said).not.toContain("\u202e");
  });
});
