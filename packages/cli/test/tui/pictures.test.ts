/**
 * Pictures of a run in the terminal: the real program in a pseudo terminal, the real kernel and a model that says what the test wants. The terminal
 * answers as kitty and as iTerm2 do, and the test reads what was sent to it.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Pixels, pngOf, pointsOf } from "@harness/tools/picture";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { type Given, Terminal } from "./support/pty.ts";
import { itermFiles, kittyFiles } from "./support/sent-pictures.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
const CLIPBOARD = fileURLToPath(new URL("../support/played-clipboard.mjs", import.meta.url));
/** Who has typed just now is still writing, and their key is no answer (`answering.ts`). */
const SETTLED_MS = 2_500;
const ESC = "\u001b";
const KIND = `${ESC}[?62;22c`;
const kitty = (asked: string): string =>
  asked.includes(`${ESC}[>0q`)
    ? `${ESC}P>|kitty(0.42.1)${ESC}\\${KIND}`
    : `${ESC}_Gi=31;OK${ESC}\\${ESC}[6;20;10t${KIND}`;
const iterm = (asked: string): string =>
  asked.includes(`${ESC}[>0q`)
    ? `${ESC}P>|iTerm2 3.5.14${ESC}\\${KIND}`
    : `${ESC}]1337;ReportCellSize=20.0;10.0;1.0${ESC}\\${KIND}`;

let shop: Workshop;
const open: Terminal[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const terminal of open.splice(0)) await terminal.close();
  await closeReplays();
  rmSync(join(shop.at.home, "config/terminal.json"), { force: true });
});
afterAll(() => shop.close());

const start = (given: Given): Terminal => {
  const terminal = new Terminal(shop, { rows: 40, ...given });
  open.push(terminal);
  return terminal;
};
const picture = (width: number, height: number, blue: number): Pixels => {
  const data = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at += 1)
    data.set([at % 256, Math.floor(at / width), blue, 255], at * 4);
  return { width, height, data };
};

/** The points of every picture that was sent to a terminal like kitty. */
const sentIn = (raw: string): Promise<Pixels[]> =>
  Promise.all(kittyFiles(raw).map((png) => pointsOf(png, 5_000, new AbortController().signal)));
const reads = (path: string) => [calls(call("c1", "read"), args({ path })), says(text("Το είδα."))];
/** Asks for the picture and waits for the end. */
async function looked(terminal: Terminal, words = "Τι δείχνει;"): Promise<void> {
  await terminal.sees("nothing works and nothing waits");
  terminal.type(words, KEY.enter);
  await terminal.sees("Το είδα.");
  await terminal.sees("succeeded");
}

describe("a picture that a run has read", () => {
  const shot = picture(200, 100, 7);

  it("is drawn below the line of its call, with nothing but its points, and is there again when the conversation is opened again", async () => {
    await shop.scene(reads("shot.png"));
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), pngOf(shot));
    const at = start({ answers: kitty });
    await looked(at);
    await vi.waitFor(async () => expect(await sentIn(at.screen.raw)).toContainEqual(shot), 20_000);
    // Its five lines stand between the call and the words of the model.
    const { lines } = at.screen;
    const line = (words: string) => lines.findIndex((one) => one.includes(words));
    expect(line("Το είδα.") - line("shot.png")).toBeGreaterThanOrEqual(6);
    at.type(KEY.ctrlC, KEY.ctrlC);
    await at.ended;
    const id = /tui --session (\S+)/.exec(at.screen.raw)?.[1] ?? "";
    expect(id).not.toBe("");

    const again = start({ answers: kitty, words: ["tui", "--session", id] });
    await again.sees("Το είδα.");
    await vi.waitFor(
      async () => expect(await sentIn(again.screen.raw)).toContainEqual(shot),
      20_000,
    );
  });

  it("is drawn in strips by the way of iTerm2, one for each line", async () => {
    await shop.scene(reads("shot.png"));
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), pngOf(shot));
    const at = start({ answers: iterm });
    await looked(at);
    await vi.waitFor(() => {
      const strips = itermFiles(at.screen.raw).filter(({ how }) =>
        how.includes("width=20;height=1;"),
      );
      expect(strips.length).toBeGreaterThanOrEqual(5);
    }, 20_000);
    expect(at.screen.raw).not.toContain(`${ESC}_Ga=T`);
  });

  it.each([
    ["a terminal that answers to neither way", {}],
    [
      "tmux, whatever is around it",
      { answers: kitty, env: { TMUX: "/tmp/x,1,0", TERM: "xterm-kitty" } },
    ],
    ["the plain form", { answers: kitty, words: ["tui", "--plain"] }],
    ["the form for a screen reader", { answers: kitty, words: ["tui", "--reader"] }],
  ] as const)(
    "leaves only its line in %s, and no sign of a picture is written",
    async (_name, given) => {
      await shop.scene(reads("shot.png"));
      shop.sees(2_000);
      writeFileSync(shop.inProject("shot.png"), pngOf(shot));
      const at = start(given);
      const isPlain = "words" in given;
      if (isPlain) {
        await at.hears("nothing works");
        at.type("Τι δείχνει;", KEY.enter);
        await at.hears("Το είδα.");
      } else await looked(at);
      await at.hears("shot.png");
      expect(at.screen.raw).not.toContain(`${ESC}_G`);
      expect(at.screen.raw).not.toContain("]1337;");
    },
  );

  it("is not drawn when the person has switched that off, and the terminal is not even asked", async () => {
    await shop.scene(reads("shot.png"));
    shop.sees(2_000);
    writeFileSync(shop.inProject("shot.png"), pngOf(shot));
    mkdirSync(join(shop.at.home, "config"), { recursive: true });
    writeFileSync(join(shop.at.home, "config/terminal.json"), '{"pictures": false}\n');
    const at = start({ answers: kitty });
    await looked(at);
    expect(at.screen.raw).not.toContain(`${ESC}[>0q`);
    expect(at.screen.raw).not.toContain(`${ESC}_G`);
  });
});

describe("other pictures of a conversation", () => {
  it("one that the person has pasted stands below their words, and one that the run has made below its name", async () => {
    const [pasted, made] = [picture(100, 60, 90), picture(60, 40, 200)];
    await shop.scene([
      calls(call("c1", "bash"), args({ command: "cp from.bin made.png" })),
      says(text("Το είδα.")),
    ]);
    shop.sees(2_000);
    writeFileSync(shop.inProject("from.bin"), pngOf(made));
    const place = join(shop.at.home, "clipboard.png");
    writeFileSync(place, pngOf(pasted));
    const HARNESS_PASTE_PROGRAM = JSON.stringify([process.execPath, CLIPBOARD, "mac", place]);
    const at = start({ answers: kitty, env: { HARNESS_PASTE_PROGRAM } });
    await at.sees("nothing works and nothing waits");
    at.type("/mode accept-edits", KEY.enter);
    await at.sees("accept-edits");
    at.type("/paste", KEY.enter);
    await at.sees("[picture 1: 100 × 60]");
    at.type(" Αντέγραψέ το", KEY.enter);
    await at.sees("look closer");
    await new Promise((done) => setTimeout(done, SETTLED_MS));
    at.type("y");
    await at.sees("Το είδα.");
    await at.sees("made.png");
    await vi.waitFor(async () => {
      const sent = await sentIn(at.screen.raw);
      expect(sent).toContainEqual(pasted);
      expect(sent).toContainEqual(made);
    }, 20_000);
  });
});
