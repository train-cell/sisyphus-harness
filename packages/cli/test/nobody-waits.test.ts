/**
 * No command waits for an answer that nobody can give (plan H12: "input required (3)", "noninteractive requests never wait indefinitely for
 * input"). The input stays open and is no terminal, as with `sleep 100 | …`, in a job of cron or below another program.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { askYes } from "../src/ask.ts";
import type { Io } from "../src/io.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
});
afterAll(() => shop.close());

/** Nothing is ever typed, and the pipe never ends. */
const openPipe = { replies: [] };

it("cron add shows the job, says that nobody can be asked, and saves nothing", async () => {
  const words = ["cron", "add", "every day at 9", "--does", "drink water"];
  const said = await shop.cli(words, openPipe);
  expect(said.exit).toBe(3);
  expect(said.err).toContain("drink water");
  expect(said.err).toContain("nobody can be asked here. Look at the job above and add --yes");
  const greek = await shop.cli(words, {
    ...openPipe,
    env: { ...shop.env, LANG: "el_GR.UTF-8" },
  });
  expect([greek.exit, greek.err]).toEqual([3, expect.stringContaining("δεν μπορεί να ρωτηθεί")]);
  expect((await shop.cli(["cron", "--json"])).json()).toEqual([]);
}, 60_000);

it("cron task does the same", async () => {
  const said = await shop.cli(["cron", "task", "every day at 9", "Read the notes"], openPipe);
  expect(said.exit, said.err).toBe(3);
  expect(said.err).toContain("Read the notes");
  expect(said.err).toContain("add --yes");
  expect((await shop.cli(["cron", "--json"])).json()).toEqual([]);
}, 60_000);

it("gateway whatsapp remove removes nothing", async () => {
  const place = join(shop.at.home, "gateways/whatsapp");
  mkdirSync(place, { recursive: true });
  writeFileSync(join(place, "mine.txt"), "mine");
  const said = await shop.cli(["gateway", "whatsapp", "remove"], openPipe);
  expect([said.exit, said.err]).toEqual([3, expect.stringContaining("Nothing was removed")]);
  expect(readFileSync(join(place, "mine.txt"), "utf8")).toBe("mine");
}, 60_000);

it("a question that a new command forgets to guard ends too, and says what has not happened", async () => {
  const quiet = () => Object.assign(new PassThrough(), { isTTY: false, columns: 80 });
  const io: Io = {
    ...{ stdin: quiet(), stdout: quiet(), stderr: quiet() },
    ...{ env: {}, cwd: "/", interrupted: new AbortController().signal, interrupt: () => undefined },
  };
  await expect(askYes(io, "Do it?", "nothing was done")).rejects.toMatchObject({
    code: "ERR_INPUT_REQUIRED",
    message: "nobody can be asked here: nothing was done",
  });
});

/** Whoever reads lines of a person themselves is not behind the guard of `askYes`, so they look for the person. */
it("every file that asks a person by itself looks whether somebody is there", () => {
  const root = join(import.meta.dirname, "../src");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".ts") && file !== "ask.ts",
  );
  const asks = files.filter((file) =>
    /\bnew Person\(/.test(readFileSync(join(root, file), "utf8")),
  );
  expect(asks.length).toBeGreaterThan(3);
  for (const file of asks)
    expect(readFileSync(join(root, file), "utf8"), file).toMatch(/\bhasPerson\(/);
});
