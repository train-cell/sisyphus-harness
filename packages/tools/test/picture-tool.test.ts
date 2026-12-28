/** `read` on a picture: what the model, a hook and a script get of it. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { writePng } from "../src/files/picture/png.ts";
import { preparePicture } from "../src/files/picture.ts";
import { ALL_OFF } from "../src/settings.ts";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const shot = writePng({ width: 6, height: 4, data: new Uint8Array(96).fill(200) });

it("gives the picture beside the words, and a hook hears the words only", async () => {
  const heard: unknown[] = [];
  // stands in: the hooks of a person, which are programs. What is asked here is only what of an answer reaches them
  const hooks = {
    before: async () => ({ action: "allow", reason: "ok" }) as const,
    after: async (_input: unknown, outcome: unknown) => {
      heard.push(outcome);
    },
  };
  const at = await world({ pictures: preparePicture, hooks });
  writeFileSync(join(at.root, "shot.png"), shot);
  const seen = await at.call("read", { path: "shot.png" });
  const text = "shot.png: a picture, 6 × 4 points. You see it beside these words.";
  expect(seen).toMatchObject({ ok: true, text });
  expect(seen.pictures).toMatchObject([{ mimeType: "image/png", width: 6, height: 4 }]);
  expect(heard).toEqual([{ ok: true, text }]);
});

it("gives a script a word and no picture", async () => {
  const settings = { ...ALL_OFF, codeMode: true };
  const at = await world({ pictures: preparePicture, settings });
  writeFileSync(join(at.root, "shot.png"), shot);
  const script = 'return await tools.read({ path: "shot.png" })';
  const said = await at.call("code", { script });
  expect(said.text).toContain("a script sees no picture: call read by itself");
  expect(said.pictures).toBeUndefined();
});
