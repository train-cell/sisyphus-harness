/** A key that somebody types into a command: no refusal repeats it, because a refusal is pasted into reports and read by agents (plan H12). */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

/** Out of pieces, so that nobody takes them for keys that were left here. */
const LONG = `demo${"Zq81Lm".repeat(6)}`;
const DASHED = ["sk", "proj", "ab_cd-Ef", "gh_ij-Kl", "mn_op-Qr"].join("-");
const HEX = "9f3c".repeat(8);
/** A password of a server at home has no form that anybody could know. */
const SHORT = "hunter-two";
const KNOWN = "in the history of your shell";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("nothing"))]);
});
afterAll(() => shop.close());

/** What it says to a person, and the message that a program gets. */
async function refused(words: readonly string[], exit = 2) {
  const [person, program] = [await shop.cli(words), await shop.cli([...words, "--json"])];
  expect([person.exit, program.exit], person.err).toEqual([exit, exit]);
  expect(person.out).toBe("");
  const { error } = program.json() as { error: { code: string; message: string } };
  return { all: person.err + program.out + program.err, message: error.message };
}

describe("a key as a word too many", () => {
  it.each([LONG, DASHED, HEX, SHORT])("key set repeats nothing of it: %s", async (key) => {
    const { all, message } = await refused(["key", "set", "demo-key", key]);
    expect(all).not.toContain(key);
    expect(message).toContain(`${BRAND.command} key set NAME`);
    expect(message).toContain(KNOWN);
    expect((await shop.cli(["key", "status", "demo-key", "--json"])).json()).toMatchObject({
      is_set: false,
    });
  });

  it.each([
    ["key", "delete", "demo-key"],
    ["key", "status", "demo-key"],
    ["models", "add", "openai", "some-model"],
    ["servers", "remove", "docs"],
    ["mcp", "signin", "docs"],
    ["mcp", "signout", "docs"],
    ["gateway", "token", "editor"],
    ["gateway", "revoke", "editor"],
    ["gateway", "hook", "shop"],
    ["gateway", "unhook", "shop"],
  ])("%s %s repeats nothing of it either", async (...words) => {
    const { all, message } = await refused([...words, SHORT]);
    expect(all).not.toContain(SHORT);
    expect(message).toContain(KNOWN);
  });
});

describe("a key anywhere else in a command", () => {
  it.each([
    ["as the command", (key: string) => [key]],
    ["as the name of the key", (key: string) => ["key", "set", key]],
    ["as the name of a key that is asked about", (key: string) => ["key", "status", key]],
    ["as the name of a key that has to go", (key: string) => ["key", "delete", key]],
    ["as an option", (key: string) => ["key", "set", "demo-key", `--${key}`]],
    ["as the form of a provider", (key: string) => ["models", "add", "a", "b", "--form", key]],
    ["as a number", (key: string) => ["history", `--limit=${key}`]],
    ["as an action", (key: string) => ["gateway", "whatsapp", key]],
    ["as a run", (key: string) => ["cancel", key]],
    ["as a word too many", (key: string) => ["init", key]],
  ])("is not repeated: %s", async (_, wordsWith) => {
    for (const key of [LONG, DASHED, HEX]) {
      const { all, message } = await refused(wordsWith(key));
      expect(all).not.toContain(key);
      expect(message).toContain(KNOWN);
    }
  });

  it("is not repeated where another part of the program refuses it: the name of a token", async () => {
    const { all, message } = await refused(["gateway", "revoke", LONG], 6);
    expect(all).not.toContain(LONG);
    expect(message).toContain(KNOWN);
  });

  it("is not repeated beside the message either, such as the address of a plugin", async () => {
    const { all, message } = await refused(["plugin", "get", `https://a.example/x?key=${LONG}`]);
    expect(all).not.toContain(LONG);
    expect(message).toContain(KNOWN);
  });

  it("is not repeated when it stands in the middle of a text", async () => {
    const { all } = await refused([`use ${DASHED} for it`]);
    expect(all).toContain("for it");
    expect(all).not.toContain(DASHED);
  });

  it("a digest that the program has printed is no key, in its own place", async () => {
    const digest = HEX.repeat(2);
    const said = await refused(["learn", "yes", "some-lesson", digest]);
    expect(said.all).not.toContain(KNOWN);
    expect(said.all).toContain(digest);
    // Anywhere else nobody knows what it is.
    const elsewhere = await refused(["learn", "yes", digest, "some-lesson"]);
    expect(elsewhere.all).not.toContain(digest);
    expect(elsewhere.message).toContain(KNOWN);
  });

  it("a long name that is no key stays, because the person has to see which one is meant", async () => {
    const run = `run-${HEX}`;
    expect((await refused(["cancel", run])).all).toContain(run);
    const folder = join(realpathSync(shop.root), LONG);
    mkdirSync(folder);
    for (const place of [join(folder, "nothing"), `./${LONG}/nothing`]) {
      const said = await refused(["import", place]);
      expect(said.message).toContain(`${LONG}/nothing is no folder`);
      expect(said.message).not.toContain(KNOWN);
    }
    // Also in the middle of the words of a task, where a sentence and its signs stand around it.
    const text = await refused([`look at "${join(shop.at.home, LONG)}/a.txt", please`]);
    expect(text.message).toContain(`${LONG}/a.txt`);
    expect(text.message).not.toContain(KNOWN);
  });
});
