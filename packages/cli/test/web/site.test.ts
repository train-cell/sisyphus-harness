/**
 * The setup of the person, read and written by the server's `site` port (plan Appendix C) with the command line's own functions, on a
 * real app home in a temporary place, with a real kernel that gives each writer its turn. No stand-in: the files are the files the command
 * reads.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { siteOf } from "../../src/web/site.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let app: string;
beforeAll(async () => {
  shop = await Workshop.open();
  app = shop.at.home;
});
afterAll(() => shop.close());

/** As it is before anybody has set something up. */
async function nothingYet(): Promise<void> {
  for (const file of ["config/models.json", "SOUL.md"]) await rm(join(app, file), { force: true });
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
    expect(await site.soul()).toEqual({ text: "", revision: null });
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

  it("keeps the price of a model that the page does not send, and the routing and the ports the person wrote", async () => {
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
    const changed = await site.changeModels(before.revision, {
      default: "lab/small",
      providers: [{ ...provider, base_url: "http://127.0.0.1:9/v2" }],
    });
    expect(changed.kind).toBe("written");
    if (changed.kind !== "written") return;
    expect(changed.models.providers[0]?.models[0]?.priced).toBe(true);
    expect(changed.models.providers[0]?.base_url).toBe("http://127.0.0.1:9/v2");
    expect(changed.models.ask_ports).toEqual([8080]);
    expect(changed.models.routing).toMatchObject({ models: ["lab/small"], local_only: true });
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
