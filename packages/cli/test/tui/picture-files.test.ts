/** The pictures among the files that a run has made or changed: which of them are looked at, and how they stand in the conversation. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetCapabilitiesCache, setCapabilityOverrides } from "@earendil-works/pi-tui";
import { pngOf } from "@harness/tools/picture";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KernelDoor } from "../../src/kernel.ts";
import { blockLines } from "../../src/tui/blocks.ts";
import type { FileChange } from "../../src/tui/changes.ts";
import type { PictureTerminal } from "../../src/tui/picture/ask.ts";
import { Gallery } from "../../src/tui/picture/gallery.ts";
import { themeOf } from "../../src/tui/theme.ts";
import { View } from "../../src/tui/view.ts";
import { kittyFiles } from "./support/sent-pictures.ts";

const TO: PictureTerminal = { way: "kitty", cell: { widthPx: 10, heightPx: 20 } };
const theme = themeOf({ width: 80, colors: "none" });
const png = (shade: number) =>
  pngOf({ width: 40, height: 40, data: new Uint8Array(40 * 40 * 4).fill(shade) });
const file = (path: string, how: FileChange["how"] = "new"): FileChange => ({
  ...{ path, how, added: 0, removed: 0, lines: [], why: "it is no text" },
});

const top = mkdtempSync(join(tmpdir(), "picture-files-"));
let root = "";
let gallery: Gallery;
beforeAll(() => setCapabilityOverrides({ images: "kitty" }));
beforeEach(() => {
  root = mkdtempSync(join(top, "project-"));
  // A real door. Files need no kernel, so it is never opened.
  const door = new KernelDoor({ APP_HOME: root });
  gallery = new Gallery(TO, door, new AbortController().signal);
});
afterAll(() => {
  setCapabilityOverrides({});
  resetCapabilitiesCache();
  rmSync(top, { recursive: true, force: true });
});

const found = async (...files: FileChange[]) => [...(await gallery.ofFiles(root, files)).keys()];

describe("the pictures among the files of a run", () => {
  it("are the ones that are there, are whole and lie in the project", async () => {
    const outside = join(top, "outside.png");
    writeFileSync(outside, png(1));
    writeFileSync(join(root, "a.png"), png(2));
    writeFileSync(join(root, "words.md"), png(3));
    writeFileSync(join(root, "broken.png"), png(4).subarray(0, 60));
    writeFileSync(join(root, "words.png"), "no picture at all");
    symlinkSync(outside, join(root, "link.png"));
    mkdirSync(join(root, "folder.png"));
    const names = ["a.png", "words.md", "broken.png", "words.png", "link.png", "folder.png"];
    expect(await found(...names.map((name) => file(name)))).toEqual(["a.png"]);
    expect(await found(file("a.png", "deleted"), file("gone.png"))).toEqual([]);
  });

  it("are never a file with the name of one with keys", async () => {
    mkdirSync(join(root, ".ssh"));
    writeFileSync(join(root, ".ssh/shot.png"), png(1));
    expect(await found(file(".ssh/shot.png"))).toEqual([]);
  });

  it("are four at most, the first ones of the list", async () => {
    const names = ["1.png", "2.png", "3.png", "4.png", "5.png"];
    for (const [nth, name] of names.entries()) writeFileSync(join(root, name), png(nth));
    expect(await found(...names.map((name) => file(name)))).toEqual(names.slice(0, 4));
  });
});

describe("the list of changed files", () => {
  const drawn = (view: View): number => {
    const block = view.blocks.find(({ kind }) => kind === "changes");
    if (block === undefined) return 0;
    return kittyFiles(blockLines(block, theme, () => false).join("\n")).length;
  };

  it("keeps its picture while the files are looked at again, and loses it with the file", async () => {
    writeFileSync(join(root, "a.png"), png(9));
    const view = new View();
    view.draws = gallery;
    view.changed([file("a.png")], root);
    await expect.poll(() => drawn(view)).toBe(1);
    // The next look makes the list anew. The picture must not blink.
    view.changed([file("a.png"), file("b.txt")], root);
    expect(drawn(view)).toBe(1);
    writeFileSync(join(root, "a.png"), "no picture any more");
    view.changed([file("a.png")], root);
    await expect.poll(() => drawn(view)).toBe(0);
  });
});
