/** A refusal of `plugin` has the form of every other one (plan H12): `error` for a program, and standard error for a person. */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("nothing"))]);
  mkdirSync(shop.inProject("broken"));
  writeFileSync(shop.inProject("broken/organ.json"), "{");
});
afterAll(() => shop.close());

describe("a refusal of a plugin", () => {
  it.each([
    [["plugin", "look", "x"], "ERR_NO_FOLDER", { place: expect.stringContaining("/x") }],
    [["plugin", "look", "broken", "x"], "ERR_", { place: expect.stringContaining("/broken") }],
    [["plugin", "get", "x"], "ERR_ADDRESS", { address: "x" }],
    [["plugin", "update", "x"], "ERR_NOT_FOUND", { id: "x" }],
    [["plugin", "try", "x"], "ERR_NO_FOLDER", { folder: expect.stringContaining("/x") }],
    [["plugin", "try", "broken"], "ERR_", {}],
    [["plugin", "add", "x"], "ERR_NO_FOLDER", { folder: expect.stringContaining("/x") }],
    [["plugin", "add", "broken", "--license", "MIT"], "ERR_", { folder: expect.any(String) }],
    [["plugin", "bundle", "nothing", "--to", "none/out"], "ERR_NO_FOLDER", {}],
  ])(
    "%j is an error for a program, and goes to standard error for a person",
    async (words, code, facts) => {
      const program = await shop.cli([...words, "--json"]);
      const value = program.json() as { error: { code: string; message: string }; refused: string };
      expect(program.exit).toBe(2);
      expect(value).toMatchObject({
        error: { code: expect.stringContaining(code), message: expect.any(String), exit_code: 2 },
        ...facts,
      });
      // A program that has read this before still finds it.
      expect(value.refused).toBe(value.error.code);
      expect(value.error.message).not.toContain(value.error.code);
      const person = await shop.cli(words);
      expect([person.exit, person.out]).toEqual([2, ""]);
      expect(person.err.replaceAll("\n", " ")).toContain(`(${value.error.code})`);
      expect(person.err.split(value.error.code)).toHaveLength(2);
    },
  );
});
