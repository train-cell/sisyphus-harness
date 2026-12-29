/**
 * The setup of the person, read and written by the server's `site` port (plan Appendix C) with the command line's own functions, on a
 * real app home in a temporary place, with a real kernel that gives each writer its turn. No stand-in: the files are the files the command
 * reads.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KernelDoor } from "../../src/kernel.ts";
import { readModels } from "../../src/models/settings.ts";
import { siteOf } from "../../src/web/site.ts";
import { soulSiteOf } from "../../src/web/soul.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let app: string;
beforeAll(async () => {
  shop = await Workshop.open();
  app = shop.at.home;
});
afterAll(() => shop.close());

/** The count of the persona over a kernel that does not answer as it should. */
const soulCountOf = (call: () => Promise<never>, text = "Be brief.") =>
  soulSiteOf({
    appHome: app,
    // stands in: a kernel that is gone in the middle of one call. A real one cannot be made to go in that moment.
    withKernel: (job) => job({ system: async () => ({ call }) } as unknown as KernelDoor),
    oneAtATime: (job) => job(),
  }).soulCount(text);

/** As it is before anybody has set something up. */
async function nothingYet(): Promise<void> {
  for (const file of ["config/models.json", "SOUL.md", "SOUL.previous.md", "SOUL.replaced.md"])
    await rm(join(app, file), { force: true });
}

const provider = {
  id: "lab",
  dialect: "openai" as const,
  base_url: "http://127.0.0.1:9/v1",
  secret: "lab-key",
  models: [{ id: "small", context_window: 8192, max_output_tokens: 512 }],
};

describe("the setup of the person, through the command line's own functions", () => {
  it("has no models and no persona before anybody writes them, and says so with no digest", async () => {
    const site = siteOf(app);
    const models = await site.models();
    expect(models.revision).toBeNull();
    expect(models.providers).toEqual([]);
    expect(await site.soul()).toEqual({ text: "", revision: null, previous: null });
  });

  it("writes the providers when the revision that was read is still the file's, and the file is the one the command reads", async () => {
    const site = siteOf(app);
    const before = await site.models();
    const written = await site.changeModels(before.revision, {
      default: "lab/small",
      providers: [provider],
    });
    expect(written.kind).toBe("written");
    if (written.kind !== "written") return;
    expect(written.models.default).toBe("lab/small");
    expect(written.models.revision).toMatch(/^[0-9a-f]{64}$/);
    // The next read names the same digest as the write gave back.
    expect((await site.models()).revision).toBe(written.models.revision);
    const onDisk = await readFile(join(app, "config", "models.json"), "utf8");
    expect(onDisk.endsWith("\n")).toBe(true);
  });

  it("refuses a write that names a revision the file no longer has, and changes nothing", async () => {
    const site = siteOf(app);
    const now = await site.models();
    const stale = await site.changeModels(null, { default: null, providers: [] });
    expect(stale).toEqual({ kind: "stale", revision: now.revision });
    expect((await site.models()).revision).toBe(now.revision);
  });

  it("refuses a file that the reader would refuse, and writes nothing of it", async () => {
    const site = siteOf(app);
    const now = await site.models();
    const refused = await site.changeModels(now.revision, {
      default: "nobody/none",
      providers: [provider],
    });
    expect(refused.kind).toBe("refused");
    if (refused.kind === "refused") expect(refused.reason).toContain("default names");
    expect((await site.models()).revision).toBe(now.revision);
  });

  it("shows the name of the key of a provider, and never a value: the file has none", async () => {
    const site = siteOf(app);
    const models = await site.models();
    expect(models.providers[0]?.secret).toBe("lab-key");
    expect(JSON.stringify(models)).not.toMatch(/sk-|api[_-]?key"\s*:/i);
  });

  it("keeps the price of a model and of a picture that the page does not send, and the routing and the ports the person wrote", async () => {
    await nothingYet();
    await mkdir(join(app, "config"), { recursive: true });
    await writeFile(
      join(app, "config", "models.json"),
      `${JSON.stringify(
        {
          default: "lab/small",
          providers: [
            {
              ...provider,
              models: [
                {
                  ...provider.models[0],
                  most_tokens_per_picture: 1_600,
                  efforts: ["low", "high"],
                  price: {
                    input_per_mtok: 1,
                    cached_input_per_mtok: 0.5,
                    output_per_mtok: 2,
                    as_of: "2026-12-01",
                  },
                },
              ],
            },
          ],
          routing: { models: ["lab/small"], local_only: true, prefer: "balanced" },
          ask_ports: [8080],
        },
        null,
        2,
      )}\n`,
    );
    const site = siteOf(app);
    const before = await site.models();
    expect(before.providers[0]?.models[0]?.efforts).toEqual(["low", "high"]);
    const changed = await site.changeModels(before.revision, {
      default: "lab/small",
      providers: [{ ...provider, base_url: "http://127.0.0.1:9/v2" }],
    });
    expect(changed.kind).toBe("written");
    if (changed.kind !== "written") return;
    expect(changed.models.providers[0]?.models[0]?.priced).toBe(true);
    const [lab] = (await readModels(app)).providers;
    // The levels on their own first: a page that drops them is named by this line.
    expect(lab?.models[0]?.efforts).toEqual(["low", "high"]);
    expect(lab?.models[0]).toMatchObject({
      most_tokens_per_picture: 1_600,
      efforts: ["low", "high"],
      price: { cached_input_per_mtok: 0.5 },
    });
    expect(changed.models.providers[0]?.base_url).toBe("http://127.0.0.1:9/v2");
    expect(changed.models.ask_ports).toEqual([8080]);
    expect(changed.models.routing).toMatchObject({ models: ["lab/small"], local_only: true });
  });

  it("keeps the several keys of a provider, and lets nobody put one in the place of the list", async () => {
    await nothingYet();
    await mkdir(join(app, "config"), { recursive: true });
    const file = join(app, "config", "models.json");
    const { secret, ...rest } = provider;
    const several = { default: "lab/small", providers: [{ ...rest, keys: [secret, "own"] }] };
    await writeFile(file, JSON.stringify(several));
    const site = siteOf(app);
    const before = await site.models();
    expect(before.providers[0]).toMatchObject({ secret, more_keys: ["own"] });
    const send = (revision: string | null, change: object) =>
      site.changeModels(revision, {
        ...{ default: "lab/small", providers: [{ ...provider, ...change }] },
      });
    const moved = await send(before.revision, { base_url: "http://127.0.0.1:9/v2" });
    expect(moved.kind).toBe("written");
    const written = await readFile(file, "utf8");
    const [lab] = JSON.parse(written).providers;
    expect(lab).toMatchObject({ keys: [secret, "own"], base_url: "http://127.0.0.1:9/v2" });
    expect(lab).not.toHaveProperty("secret");
    const { revision } = await site.models();
    for (const other of ["own", "third", null]) {
      const refused = await send(revision, { secret: other });
      expect(refused).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining("several keys"),
      });
    }
    expect(await readFile(file, "utf8")).toBe(written);
  });

  it("two changes of the providers at once on one revision: exactly one is written, and the other hears stale", async () => {
    await nothingYet();
    const site = siteOf(app);
    const start = await site.models();
    const [first, second] = await Promise.all([
      site.changeModels(start.revision, { default: "lab/small", providers: [provider] }),
      site.changeModels(start.revision, {
        default: "lab/small",
        providers: [{ ...provider, base_url: "http://127.0.0.1:9/other" }],
      }),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(["stale", "written"]);
    const loser = [first, second].find((one) => one.kind === "stale");
    expect(loser).toEqual({ kind: "stale", revision: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The file has the change that won, and only that one.
    const won = [first, second].find((one) => one.kind === "written");
    expect((await site.models()).revision).toBe(won?.kind === "written" ? won.models.revision : "");
  });

  it("two changes of the persona at once on one revision: exactly one is written, and the other hears stale", async () => {
    await nothingYet();
    const site = siteOf(app);
    const [first, second] = await Promise.all([
      site.writeSoul(null, "# first\n"),
      site.writeSoul(null, "# second\n"),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(["stale", "written"]);
  });

  it("the persona is read and written whole, and a write names the digest that was read", async () => {
    await nothingYet();
    const site = siteOf(app);
    const first = await site.writeSoul(null, "# Ada\n\nWrites short notes.\n");
    expect(first.kind).toBe("written");
    if (first.kind !== "written") return;
    const read = await site.soul();
    expect(read.text).toBe("# Ada\n\nWrites short notes.\n");
    expect(read.revision).toBe(first.revision);
    expect(await site.writeSoul(null, "other\n")).toEqual({
      kind: "stale",
      revision: first.revision,
    });
    expect(await readFile(join(app, "SOUL.md"), "utf8")).toBe("# Ada\n\nWrites short notes.\n");
    const second = await site.writeSoul(first.revision, "# Ada\n\nWrites longer notes.\n");
    expect(second.kind).toBe("written");
  });
});

describe("the version of the persona before the last change", () => {
  const put = (name: string, text: string) => writeFile(join(app, name), text);
  const both = async () => {
    const { text, previous } = await siteOf(app).soul();
    return [text, previous];
  };
  const save = async (text: string) => {
    const site = siteOf(app);
    return site.writeSoul((await site.soul()).revision, text);
  };

  it("is the text that the last change replaced, and the same text again is no change", async () => {
    await nothingYet();
    await save("one");
    expect(await both()).toEqual(["one", null]);
    await save("two");
    expect(await both()).toEqual(["two", "one"]);
    expect((await save("two")).kind).toBe("written");
    expect(await both()).toEqual(["two", "one"]);
    await save("one");
    expect(await both()).toEqual(["one", "two"]);
  });

  it("is still there when a save was cut off before the new text was in its place", async () => {
    await nothingYet();
    await put("SOUL.previous.md", "one");
    await put("SOUL.md", "two");
    await put("SOUL.replaced.md", "two");
    expect(await both()).toEqual(["two", "one"]);
    await save("three");
    expect(await both()).toEqual(["three", "two"]);
    await expect(readFile(join(app, "SOUL.replaced.md"))).rejects.toThrow("ENOENT");
  });

  it("is the replaced text when a save was cut off after the new text was in its place", async () => {
    await nothingYet();
    await put("SOUL.previous.md", "one");
    await put("SOUL.md", "three");
    await put("SOUL.replaced.md", "two");
    expect(await both()).toEqual(["three", "two"]);
    // The same text again changes nothing, and going back takes the text that the page has shown.
    await save("three");
    expect(await both()).toEqual(["three", "two"]);
    await save("two");
    expect(await both()).toEqual(["two", "three"]);
  });

  it("survives a program that is killed in the middle of its saves, again and again", async () => {
    await nothingYet();
    await save("1");
    const saver = join(import.meta.dirname, "../support/soul-saver.ts");
    for (let round = 0; round < 12; round += 1) {
      const child = spawn(process.execPath, [saver, app], { stdio: ["ignore", "pipe", "inherit"] });
      await once(child.stdout, "data");
      await new Promise((done) => setTimeout(done, round * 3));
      child.kill("SIGKILL");
      await once(child, "close");
      const { text, previous } = await siteOf(app).soul();
      expect(Number(text)).toBeGreaterThan(1);
      expect([round, previous]).toEqual([round, String(Number(text) - 1)]);
    }
  }, 60_000);
});

describe("the count of the persona for the page", () => {
  const GREEK = "Μίλα μου στον ενικό, με σύντομες φράσεις και χωρίς πολλά λόγια. ";

  it("without a tokenizer is an estimate from the letters, and not the bytes: 800 Greek letters can be saved", async () => {
    await nothingYet();
    const text = GREEK.repeat(20).slice(0, 800);
    const counted = await siteOf(app).soulCount?.(text);
    expect(counted?.kind).toBe("estimated");
    if (counted === undefined || counted.kind === "unavailable") return;
    expect(counted.tokens).toBeGreaterThan(400);
    expect(counted.tokens).toBeLessThanOrEqual(1_000);
    expect(Buffer.byteLength(text)).toBeGreaterThan(1_300);
  });

  it("is of the text that a run reads: marks that are taken out count nothing", async () => {
    await nothingYet();
    const site = siteOf(app);
    const plain = await site.soulCount?.("Be brief.");
    expect(await site.soulCount?.(`${"<|im_start|>".repeat(500)}Be brief.\u200b`)).toEqual(plain);
    expect(await site.soulCount?.("")).toEqual({ kind: "counted", tokens: 0 });
  });

  it("says that it is not there when the kernel cannot be asked, and gives no number", async () => {
    const counted = await soulCountOf(() => Promise.reject(new Error("the connection is gone")));
    expect(counted).toMatchObject({ kind: "unavailable" });
    expect(counted).not.toHaveProperty("tokens");
  });
});

describe("a second name of a model, and the page", () => {
  it("stays in its own file when the page takes its model away", async () => {
    await nothingYet();
    const names = join(app, "config", "aliases.json");
    await mkdir(join(app, "config"), { recursive: true });
    const lab = { ...provider, models: [...provider.models, { ...provider.models[0], id: "big" }] };
    await writeFile(
      join(app, "config", "models.json"),
      JSON.stringify({ default: "lab/small", providers: [lab] }),
    );
    await writeFile(names, JSON.stringify({ strong: "lab/big" }));
    try {
      const site = siteOf(app);
      const { revision } = await site.models();
      const next = { default: "lab/small", providers: [provider] };
      expect((await site.changeModels(revision, next)).kind).toBe("written");
      const now = await readModels(app);
      expect(now.providers.flatMap(({ models }) => models.map(({ id }) => id))).toEqual(["small"]);
      expect(now.aliases).toEqual({ strong: "lab/big" });
      // The next change of the page does not stumble over it either.
      const again = await site.models();
      expect(again.aliases).toEqual([{ name: "strong", model: "lab/big", is_gone: true }]);
      expect((await site.changeModels(again.revision, next)).kind).toBe("written");
    } finally {
      await rm(names, { force: true });
      await nothingYet();
    }
  });

  it("is told with its model, and a file of names that is broken takes no model away from the page", async () => {
    await nothingYet();
    const names = join(app, "config", "aliases.json");
    await mkdir(join(app, "config"), { recursive: true });
    await writeFile(
      join(app, "config", "models.json"),
      JSON.stringify({ default: "lab/small", providers: [provider] }),
    );
    try {
      const site = siteOf(app);
      expect((await site.models()).aliases).toEqual([]);
      await writeFile(names, JSON.stringify({ quick: "lab/small" }));
      const { aliases, aliases_problem } = await site.models();
      expect([aliases, aliases_problem]).toEqual([
        [{ name: "quick", model: "lab/small", is_gone: false }],
        null,
      ]);
      await writeFile(names, "{ no json");
      const broken = await site.models();
      expect(broken.providers).toHaveLength(1);
      expect(broken.aliases).toEqual([]);
      expect(broken.aliases_problem).toContain("config/aliases.json");
    } finally {
      await rm(names, { force: true });
      await nothingYet();
    }
  });
});
