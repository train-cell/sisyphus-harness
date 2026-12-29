/**
 * The models of the owner as this computer sees them now (plan §14, §15): which server has which model in memory, and which models are not
 * asked at all. The servers are plain HTTP servers of the test on 127.0.0.1 that speak the answers of the real ones: a real server is the
 * owner's and may not be touched here. stands in: the servers of the models; the file of the owner and the reader are the real ones.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeServers, OLLAMA, serve } from "../../../router/test/support/server.ts";
import { ModelsNowReader } from "../../src/web/models-now.ts";

const homes: string[] = [];
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});
afterEach(closeServers);

/** An app home whose models file names the given providers, and nothing else. */
function homeWith(providers: readonly unknown[], chosen: string | null = null): string {
  const home = mkdtempSync(join(tmpdir(), "models-now-"));
  homes.push(home);
  mkdirSync(join(home, "config"));
  writeFileSync(
    join(home, "config", "models.json"),
    JSON.stringify({ default: chosen, providers }),
  );
  return home;
}

const local = (id: string, baseUrl: string, models: readonly string[]) => ({
  id,
  dialect: "openai",
  base_url: baseUrl,
  models: models.map((model) => ({ id: model, context_window: 8_192, max_output_tokens: 1_024 })),
});

/** The record is not read here: the reader is told that nobody has a call yet, which is what a new home says. */
const nothingRecorded = async () => null;
/** No kernel works in these tests. What a real one says of the requests is in metrics.test.ts. */
const nothingNow = async () => null;

const PS = {
  models: [{ name: "qwen3:8b", size: 5_200_000_000, expires_at: "2026-12-27T10:05:00Z" }],
};

describe("the models of the owner, as this computer sees them", () => {
  it("says which model a server on this computer has in memory, and asks no far server", async () => {
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": PS });
    const home = homeWith([
      local("here", fake.baseUrl, ["qwen3:8b"]),
      local("cloud", "https://models.example/v1", ["big"]),
    ]);
    const now = await new ModelsNowReader({
      appHome: home,
      recorded: nothingRecorded,
      load: nothingNow,
    }).read();
    const [here, cloud] = now.providers;
    expect(here).toMatchObject({
      provider_id: "here",
      server: "answers",
      loaded: [{ name: "qwen3:8b", memory_bytes: 5_200_000_000 }],
      models: [{ model_id: "qwen3:8b", last_call: null }],
    });
    expect(cloud).toEqual({
      provider_id: "cloud",
      server: "not_asked",
      loaded: null,
      models: [{ model_id: "big", last_call: null }],
      requests: null,
    });
    // Only the list and the list of what is in memory are asked of the server.
    expect(fake.asked.map((line) => line.split(" ")[1]).sort()).toEqual(["/api/ps", "/v1/models"]);
  });

  it("says that work in the background waits while only another model than the chosen one is in memory", async () => {
    const fake = await serve({ ...OLLAMA("night:4b", "sha256:aa"), "/api/ps": PS });
    const waits = async (chosen: string | null) => {
      const home = homeWith([local("here", fake.baseUrl, ["qwen3:8b", "night:4b"])], chosen);
      const settings = { appHome: home, recorded: nothingRecorded, load: nothingNow };
      return (await new ModelsNowReader(settings).read()).holds_background;
    };
    expect(await waits("here/night:4b")).toBe(true);
    expect(await waits("here/qwen3:8b")).toBe(false);
    expect(await waits(null)).toBe(false);
  });

  it("gives one reading to whoever asks at once, and asks each server once for it", async () => {
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": PS });
    const home = homeWith([
      local("here", fake.baseUrl, ["qwen3:8b"]),
      // Two providers that name the same server: one question, and both get its answer.
      local("again", fake.baseUrl, ["qwen3:8b"]),
    ]);
    const reader = new ModelsNowReader({
      appHome: home,
      recorded: nothingRecorded,
      load: nothingNow,
    });
    const all = await Promise.all(Array.from({ length: 5 }, () => reader.read()));
    expect(new Set(all.map((one) => one.read_at)).size).toBe(1);
    expect(fake.asked.filter((line) => line.includes("/v1/models"))).toHaveLength(1);
    expect(all[0]?.providers.map((one) => one.loaded)).toEqual([
      [
        {
          name: "qwen3:8b",
          memory_bytes: 5_200_000_000,
          until_ms: Date.parse("2026-12-27T10:05:00Z"),
        },
      ],
      [
        {
          name: "qwen3:8b",
          memory_bytes: 5_200_000_000,
          until_ms: Date.parse("2026-12-27T10:05:00Z"),
        },
      ],
    ]);
  });

  it("says that a server does not answer when it hangs, and keeps the others", async () => {
    const silent: Server = createServer(() => {
      // Never answers.
    });
    await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
    const { port } = silent.address() as AddressInfo;
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": PS });
    try {
      const home = homeWith([
        local("hangs", `http://127.0.0.1:${port}/v1`, ["m"]),
        local("here", fake.baseUrl, ["qwen3:8b"]),
      ]);
      const [hangs, here] = (
        await new ModelsNowReader({
          appHome: home,
          recorded: nothingRecorded,
          load: nothingNow,
        }).read()
      ).providers;
      expect(hangs).toMatchObject({ server: "does_not_answer", loaded: null });
      expect(here).toMatchObject({ server: "answers", loaded: [{ name: "qwen3:8b" }] });
    } finally {
      silent.closeAllConnections();
      await new Promise((done) => silent.close(done));
    }
  });

  it("has no provider at all when the owner has set up none", async () => {
    const home = homeWith([]);
    expect(
      await new ModelsNowReader({
        appHome: home,
        recorded: nothingRecorded,
        load: nothingNow,
      }).read(),
    ).toMatchObject({ providers: [] });
  });
});
