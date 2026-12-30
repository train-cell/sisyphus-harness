/**
 * A tool pack that the harness has grown goes to somebody else (plan §10.7, §12 "Bundles"): `grow` makes it out of the words of the person, it
 * comes into use, `plugin bundle` writes it into a folder, and in a second home it is looked at and added like the plugin of any stranger. The
 * program, both kernels, the engine, the kit and the scan of the export are the real ones.
 * stands in: the model that writes the pack (`played.ts`), and the word of the gate after a whole trial (`Changes`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { decode } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Changes, folderTexts, TOOL_PACK } from "../support/changes.ts";
import { changesOf } from "../support/strangers.ts";
import { Workshop } from "../support/workshop.ts";
import { candidatesOf, growing, measured, writerIn } from "./played.ts";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000 });
/** No word of it stands in the pack that the played model writes. */
const WISH = ["πόσες", "σειρές", "έχει", "το", "γράμμα", "του", "σπιτονοικοκύρη", "landlord"];
const WRITE = "Write this folder?";

let mine: Workshop;
let theirs: Workshop;
let changes: Changes;
/** The pack in the store of the one who has it. */
let grown: { artifact_id: string; candidate_id: string; sha256: string };

beforeAll(async () => {
  [mine, theirs] = [
    await Workshop.open({ keepsSecrets: true }),
    await Workshop.open({ keepsSecrets: true }),
  ];
  changes = await Changes.in(mine);
  await Changes.in(theirs);
  for (const shop of [mine, theirs]) await shop.scene([says(text("Έτοιμο."))]);
  await growing(mine);
  expect((await theirs.cli(["flags", "set", "evolve.propose", "on"])).exit).toBe(0);
  await measured(mine);
  const writer = writerIn(mine, "answers", join(mine.at.home, "..", "asked.json"));
  const said = await mine.cli(["grow", "--new", ...WISH, "--writer", writer, "--json"]);
  expect(said.exit, said.out + said.err).toBe(0);
  grown = said.json() as typeof grown;
  await changes.wins(grown.candidate_id);
});
afterAll(async () => {
  await closeReplays();
  await mine.close();
  await theirs.close();
});

const versionAt = (id: string, sha256: string) =>
  join(mine.at.home, "store", "artifacts", id, "versions", sha256);
const bundle = (id: string, to: string) =>
  mine.cli(["plugin", "bundle", id, "--to", to, "--license", "MIT"], {
    isTerminal: true,
    replies: [[WRITE, "y"]],
  });
const add = (place: string, id: string) =>
  theirs.cli(["plugin", "add", place, id], {
    isTerminal: true,
    replies: [["with these rights?", "y"]],
  });

describe("a grown pack for somebody else", () => {
  it("says in its organ.json which files it has, as the contract wants it", () => {
    const folder = versionAt(grown.artifact_id, grown.sha256);
    const organ = decode(
      "OrganManifest",
      JSON.parse(readFileSync(join(folder, "organ.json"), "utf8")),
    );
    const others = readdirSync(folder).filter((name) => name !== "organ.json");
    expect(organ.files.map(({ path }) => path)).toEqual(others.sort());
  });

  it("goes into a bundle without a word of the wish and without a path, and comes into a second home like any other plugin", async () => {
    const list = await mine.cli(["plugin", "bundle", "--json"]);
    expect(list.json(), list.err).toEqual({
      parts: [{ id: grown.artifact_id, sort: "plugin", about: "1.0.0" }],
      problems: [],
    });
    const to = join(mine.root, "..", "for-somebody");
    const done = await bundle(grown.artifact_id, to);
    expect(done.exit, done.out + done.err).toBe(0);

    // What the harness knows of the person and of the growth, and nobody else has to.
    const [proposal] = await candidatesOf(mine);
    const kept = await mine.at.system.call("store.get_manifest", {
      ...{ artifact_id: grown.artifact_id, sha256: grown.sha256 },
    });
    const own = [
      ...WISH.filter((word) => word.length > 4),
      ...[mine.at.home, mine.root, homedir(), "/private/", "/Users/"],
      ...[grown.candidate_id, kept.origin.reference, proposal?.contract.weakness ?? ""],
    ];
    const texts = Object.entries(folderTexts(to));
    expect(texts.map(([path]) => path).sort()).toEqual(
      [
        "hub.json",
        ...[
          "README.md",
          "cases.json",
          "entry.mjs",
          "organ.json",
          "text-test.json",
          "tools.json",
        ].map((name) => `plugins/${grown.artifact_id}/${name}`),
      ].sort(),
    );
    for (const [path, said] of texts)
      for (const one of own) {
        expect(one).not.toBe("");
        expect(said.toLowerCase().includes(one.toLowerCase()), `${one} in ${path}`).toBe(false);
      }

    const seen = await theirs.cli(["plugin", "look", to, "--json"]);
    expect(seen.exit, seen.err).toBe(0);
    const { plugins } = seen.json() as { plugins: { id: string; stopped: unknown }[] };
    expect(plugins).toMatchObject([{ id: grown.artifact_id, stopped: null, standing: "new" }]);
    const added = await add(to, grown.artifact_id);
    expect(added.exit, added.out + added.err).toBe(0);
    const [change, ...others] = await changesOf(theirs, grown.artifact_id);
    expect(others).toEqual([]);
    // The yes there was for a plugin of somebody else: it waits for its trial and is in no use.
    expect(change).toMatchObject({ status: "staged", trust_ring: "ring_2b" });
    expect(change?.manifest.origin).toMatchObject({ kind: "imported", license: "MIT" });
  });

  it("goes as well when it was grown before its organ.json named the files", async () => {
    const before = "toolpack-grow-of-before";
    const texts = folderTexts(versionAt(grown.artifact_id, grown.sha256));
    const organ = JSON.parse(texts["organ.json"] ?? "");
    const old = { ...organ, organ_id: before, files: [] };
    const said = `${JSON.stringify(old, null, 2)}\n`;
    await changes.tried("cand-of-before", before, { ...texts, "organ.json": said }, TOOL_PACK);
    const to = join(mine.root, "..", "of-before");
    const done = await bundle(before, to);
    expect(done.exit, done.out + done.err).toBe(0);
    const seen = await theirs.cli(["plugin", "look", to, before, "--json"]);
    expect(seen.exit, seen.out + seen.err).toBe(0);
  });
});
