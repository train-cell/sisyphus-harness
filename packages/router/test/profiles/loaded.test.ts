/**
 * What a model server on this computer says is loaded right now (plan §15 "Live Hardware & Local LLM Monitor"): asked only for `/v1/models`
 * and, for Ollama, `/api/ps`. A far server is never asked, and a server that says nonsense says nothing.
 * stands in: the model servers are plain HTTP servers of the test on 127.0.0.1 that speak the answers of the real ones, because a real
 * server is the owner's and may not be touched here.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadedOn } from "../../src/index.ts";
import { closeServers, LM_STUDIO, OLLAMA, serve } from "../support/server.ts";

afterEach(closeServers);

const place = (baseUrl: string, modelId = "qwen3:8b") => ({ provider: "here", baseUrl, modelId });

const PS = {
  models: [
    {
      name: "qwen3:8b",
      model: "qwen3:8b",
      size: 5_200_000_000,
      size_vram: 5_200_000_000,
      expires_at: "2026-12-27T10:05:00Z",
      context_length: 8_192,
    },
  ],
};

describe("what a server on this computer has loaded", () => {
  it("names each loaded model with its memory and until when it stays, from what the server says", async () => {
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": PS });
    const loaded = await loadedOn(place(fake.baseUrl), AbortSignal.timeout(10_000));
    expect(loaded).toEqual({
      state: "answers",
      loaded: [
        {
          name: "qwen3:8b",
          memory_bytes: 5_200_000_000,
          until_ms: Date.parse("2026-12-27T10:05:00Z"),
        },
      ],
    });
    // Nothing but the list and the list of what is loaded is asked, and nothing is loaded or changed.
    expect(fake.asked.map((line) => line.split(" ")[1]).sort()).toEqual(["/api/ps", "/v1/models"]);
  });

  it("says that nothing is loaded when the server says so, and does not ask it for more", async () => {
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": { models: [] } });
    expect(await loadedOn(place(fake.baseUrl), AbortSignal.timeout(10_000))).toEqual({
      state: "answers",
      loaded: [],
    });
  });

  it("says that it does not know which model is loaded on a server whose list does not say it", async () => {
    // oMLX and LM Studio list what they have; this list does not say what is in memory.
    const fake = await serve(LM_STUDIO("qwen3-8b-4bit"));
    const loaded = await loadedOn(
      place(fake.baseUrl, "qwen3-8b-4bit"),
      AbortSignal.timeout(10_000),
    );
    expect(loaded).toEqual({ state: "answers", loaded: null });
    expect(fake.asked.map((line) => line.split(" ")[1])).toEqual(["/v1/models"]);
  });

  it("says that a server does not answer when nobody is there, and when it takes longer than a second", async () => {
    const silent: Server = createServer(() => {
      // Never answers: the question must give up by itself.
    });
    await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
    const { port } = silent.address() as AddressInfo;
    const started = Date.now();
    try {
      expect(
        await loadedOn(place(`http://127.0.0.1:${port}/v1`), AbortSignal.timeout(10_000)),
      ).toEqual({
        state: "no_answer",
      });
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      silent.closeAllConnections();
      await new Promise((done) => silent.close(done));
    }
  });

  it.each([401, 403])(
    "says that a server wants a key when it refuses the question with %i, and asks no more",
    async (status) => {
      const asked: string[] = [];
      const locked: Server = createServer((request, response) => {
        asked.push(request.url ?? "");
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "API key required" } }));
      });
      await new Promise<void>((done) => locked.listen(0, "127.0.0.1", done));
      const { port } = locked.address() as AddressInfo;
      try {
        expect(
          await loadedOn(place(`http://127.0.0.1:${port}/v1`), AbortSignal.timeout(10_000)),
        ).toEqual({ state: "wants_key" });
        expect(asked).toEqual(["/v1/models"]);
      } finally {
        locked.closeAllConnections();
        await new Promise((done) => locked.close(done));
      }
    },
  );

  it("never asks a server that is not on this computer, and says that it was not asked", async () => {
    const far = await serve({});
    const elsewhere = far.baseUrl.replace("127.0.0.1", "models.example");
    expect(await loadedOn(place(elsewhere), AbortSignal.timeout(10_000))).toEqual({
      state: "not_asked",
    });
    // A name that can lead elsewhere is no place of this computer either.
    const byName = far.baseUrl.replace("127.0.0.1", "localhost");
    expect(await loadedOn(place(byName), AbortSignal.timeout(10_000))).toEqual({
      state: "not_asked",
    });
    expect(far.asked).toEqual([]);
  });

  it("takes a nonsense answer for nothing: a huge number, a name with control signs or too long, and a page of HTML", async () => {
    const huge = {
      models: [
        { name: "qwen3:8b", size: 9e15, expires_at: "2026-12-27T10:05:00Z" },
        { name: "bad\u0007name", size: 1_000 },
        { name: "bad\u202ename", size: 1_000 },
        { name: "x".repeat(10_000), size: 1_000 },
      ],
    };
    const fake = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": huge });
    expect(await loadedOn(place(fake.baseUrl), AbortSignal.timeout(10_000))).toEqual({
      state: "answers",
      loaded: [
        { name: "qwen3:8b", memory_bytes: null, until_ms: Date.parse("2026-12-27T10:05:00Z") },
      ],
    });
    const page = await serve({});
    const html = createServer((_, response) => {
      response.setHeader("content-type", "text/html");
      response.end("<!doctype html><title>no</title>");
    });
    await new Promise<void>((done) => html.listen(0, "127.0.0.1", done));
    const { port } = html.address() as AddressInfo;
    try {
      expect(
        await loadedOn(place(`http://127.0.0.1:${port}/v1`), AbortSignal.timeout(10_000)),
      ).toEqual({
        state: "no_answer",
      });
    } finally {
      html.closeAllConnections();
      await new Promise((done) => html.close(done));
    }
    expect(page.asked).toEqual([]);
  });
});
