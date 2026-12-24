/** The local OpenAI-compatible API over real sockets on 127.0.0.1 and ::1, with the real kernel behind it (plan H9, C). */
import { chmodSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LocalApi, startLocalApi } from "../../src/openai/server.ts";
import { createToken, loadDigest, TOKEN_PREFIX } from "../../src/openai/token.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const CHAT = {
  model: "owner-profile",
  messages: [{ role: "user", content: "Γεια, hello" }],
};

describe("local OpenAI-compatible API", () => {
  let home: TestHome;
  let api: LocalApi;
  let token: string;
  let tokenFile: string;

  beforeEach(async () => {
    home = await openHome();
    await mkdir(join(home.home, "gateway"), { recursive: true });
    tokenFile = join(home.home, "gateway", "openai-token.sha256");
    token = await createToken(tokenFile);
    api = await startLocalApi({ enabled: true, kernel: home.system, tokenFile });
  });
  afterEach(async () => {
    await api.close();
    await home.close();
  });

  // A function, because the token is made in beforeEach, after this line runs.
  const authHeaders = () => ({ authorization: `Bearer ${token}` });

  it("the token is kept only as a digest, in a file that only the owner can read", () => {
    const text = readFileSync(tokenFile, "utf8");
    expect(text).not.toContain(token);
    expect(text).toMatch(/^[0-9a-f]{64}\n$/);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(token.startsWith(TOKEN_PREFIX)).toBe(true);
  });

  it("a token file that others can read is refused, so the API does not start on it", async () => {
    chmodSync(tokenFile, 0o644);
    await expect(loadDigest(tokenFile)).rejects.toThrow(/ERR_TOKEN_FILE/);
    await expect(startLocalApi({ enabled: true, kernel: home.system, tokenFile })).rejects.toThrow(
      /ERR_TOKEN_FILE/,
    );
    chmodSync(tokenFile, 0o600);
  });

  it("is off unless the owner switches it on", async () => {
    await expect(startLocalApi({ kernel: home.system, tokenFile })).rejects.toThrow(
      /ERR_LOCAL_API_OFF/,
    );
    await expect(startLocalApi({ enabled: "on", kernel: home.system, tokenFile })).rejects.toThrow(
      /ERR_SWITCH/,
    );
  });

  it("listens on 127.0.0.1 and ::1 only, with the same port on both", async () => {
    expect(api.urls).toEqual([`http://127.0.0.1:${api.port}`, `http://[::1]:${api.port}`]);
    for (const base of api.urls) {
      const reply = await fetch(`${base}/v1/models`, { headers: authHeaders() });
      expect(reply.status).toBe(200);
    }
  });

  it("lists the profiles of the kernel in the shape the OpenAI clients read", async () => {
    const reply = await fetch(`http://127.0.0.1:${api.port}/v1/models`, { headers: authHeaders() });
    const body = (await reply.json()) as {
      object: string;
      data: { id: string; object: string; owned_by: string }[];
    };
    const profiles = await home.system.call("profiles.list", { limit: 100, cursor: null });
    expect(body.object).toBe("list");
    expect(body.data.map((m) => m.id)).toEqual(profiles.items.map((p) => p.profile_id));
    for (const model of body.data)
      expect(model).toMatchObject({ object: "model", owned_by: "harness" });
  });

  it("a valid chat request is checked and then answered 501, since no run is wired yet", async () => {
    const reply = await fetch(`http://127.0.0.1:${api.port}/v1/chat/completions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify(CHAT),
    });
    expect(reply.status).toBe(501);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(
      "not_implemented",
    );
  });

  it("a chat request with a field we do not know is refused with 400, not ignored", async () => {
    const reply = await fetch(`http://127.0.0.1:${api.port}/v1/chat/completions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ ...CHAT, functions: [] }),
    });
    expect(reply.status).toBe(400);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(
      "unrecognized_request_argument",
    );
  });

  it("a chat request with n other than 1, a stream that is not a boolean, or no messages is refused with 400", async () => {
    const bad = [
      { ...CHAT, n: 2 },
      { ...CHAT, stream: "yes" },
      { model: "x", messages: [] },
      { ...CHAT, messages: [{ role: "robot", content: "x" }] },
    ];
    for (const body of bad) {
      const reply = await fetch(`http://127.0.0.1:${api.port}/v1/chat/completions`, {
        method: "POST",
        headers: { ...authHeaders(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(reply.status).toBe(400);
    }
  });

  it("a body that is not strict JSON, or not a JSON object, is refused with 400", async () => {
    for (const text of ["{'model': 'x'}", "[1,2]", '{"model": "x", }']) {
      const reply = await fetch(`http://127.0.0.1:${api.port}/v1/chat/completions`, {
        method: "POST",
        headers: { ...authHeaders(), "content-type": "application/json" },
        body: text,
      });
      expect(reply.status).toBe(400);
    }
  });

  it("a chat body of another content type is refused with 415", async () => {
    const reply = await fetch(`http://127.0.0.1:${api.port}/v1/chat/completions`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "text/plain" },
      body: JSON.stringify(CHAT),
    });
    expect(reply.status).toBe(415);
  });
});
