/** The played provider of the experiments (plan §11.6): its counts come from the requests, and its pace from the settings. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ModelServer,
  type ModelServerOptions,
  startModelServer,
} from "../../../../evals/experiments/lib/model-server.ts";
import { digestOf, recordingFor } from "../../../../evals/experiments/lib/recording.ts";
import { cassetteOf, says, text } from "../../../runtime/test/support/replay.ts";

const open: ModelServer[] = [];
const made: string[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function played(turns: unknown[], more: Partial<ModelServerOptions> = {}) {
  const cassette = cassetteOf(turns);
  const server = await startModelServer({
    ...{ model: "played", cassette, contextWindow: 32_000 },
    ...more,
  });
  open.push(server);
  const ask = async (...messages: string[]) => {
    const answer = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({
        model: "played",
        stream: true,
        messages: messages.map((content) => ({ role: "user", content })),
      }),
    });
    return { status: answer.status, text: await answer.text() };
  };
  return { server, ask };
}

const usageIn = (stream: string) =>
  /"usage":(\{.*?\}\})/.exec(stream)?.[1] === undefined
    ? null
    : JSON.parse(/"usage":(\{.*?\}\})/.exec(stream)?.[1] ?? "null");

describe("the played provider", () => {
  it("counts the tokens of the request that really came, and what its cache already had", async () => {
    const { server, ask } = await played([
      says(text("Γεια")),
      says(text("Hello")),
      says(text("x")),
    ]);
    const long = "α".repeat(4_000);
    const first = await ask(long);
    const second = await ask(long, "και τώρα;");
    expect(first.text).toContain("Γεια");
    const [one, two] = [usageIn(first.text), usageIn(second.text)];
    // 8,000 bytes of Greek and the frame around them.
    expect(one.prompt_tokens).toBeGreaterThan(2_000);
    expect(one).toMatchObject({
      completion_tokens: 2,
      prompt_tokens_details: { cached_tokens: 0 },
    });
    const { cached_tokens } = two.prompt_tokens_details;
    expect(two.prompt_tokens).toBeGreaterThan(one.prompt_tokens);
    expect(cached_tokens % 128).toBe(0);
    expect(one.prompt_tokens - cached_tokens).toBeLessThan(128);
    expect(server.calls.map(({ usage }) => usage)).toEqual([one, two]);
  });

  it("keeps a short beginning not in the cache, as a real provider does", async () => {
    const { ask } = await played([says(text("a")), says(text("b"))]);
    await ask("short");
    expect(usageIn((await ask("short")).text).prompt_tokens_details.cached_tokens).toBe(0);
  });

  it("gives the same numbers for the same requests", async () => {
    const run = async () => {
      const { server, ask } = await played([says(text("ένα")), says(text("δύο"))]);
      await ask("Διόρθωσε το a.py");
      await ask("Διόρθωσε το a.py", "ok");
      return server.calls.map(({ usage }) => usage);
    };
    expect(await run()).toEqual(await run());
  });

  it("says who it is in every attempt, whatever its port, and to whom it hands the words on", async () => {
    const about = async (more: Partial<ModelServerOptions> = {}) => {
      const { server } = await played([says(text("x"))], more);
      const answer = await fetch(`${server.url}/api/tags`);
      return ((await answer.json()) as { models: { digest: string; remote_host?: string }[] })
        .models[0];
    };
    const [one, two] = [await about(), await about({ sentTo: "played.example.com" })];
    expect(one?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(two?.digest).toBe(one?.digest);
    expect([one?.remote_host, two?.remote_host]).toEqual([undefined, "played.example.com"]);
  });

  it("notes a request for which the recording has nothing, and one after its end", async () => {
    const { server, ask } = await played([{ ...says(text("ναι")), when: { contains: "άλλο" } }]);
    expect((await ask("Τι;")).status).toBe(200);
    const late = await ask("Τι;");
    expect(late.status).toBe(400);
    expect(late.text).toContain("ERR_REPLAY_EXHAUSTED");
    expect(server.calls.map(({ is_recorded }) => is_recorded)).toEqual([false, false]);
    expect(server.calls[1]?.usage).toBeNull();
  });

  it("shows the recording which tools the request offers, and counts nothing for that", async () => {
    const at = (contains: string, word: string) => ({ ...says(text(word)), when: { contains } });
    const turns = [at("[offered] tool_search", "it searches"), at("[offered] read", "it reads")];
    const { server } = await played(turns);
    const ask = async (...names: string[]) => {
      const answer = await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({
          ...{ model: "played", stream: true, messages: [{ role: "user", content: "Τι;" }] },
          tools: names.map((name) => ({ type: "function", function: { name, parameters: {} } })),
        }),
      });
      return await answer.text();
    };
    expect(await ask("read")).toContain("it reads");
    expect(await ask("read", "tool_search")).toContain("it searches");
    expect(server.calls.map(({ offered }) => offered)).toEqual([["read"], ["read", "tool_search"]]);
    // The frame of the message is 30 bytes and each tool about 60, so a line more would be seen here.
    expect(server.calls[0]?.usage?.prompt_tokens).toBeLessThan(35);
  });

  it("shows the recording whose part it is, and tells two agents with the same task apart", async () => {
    const at = (contains: string, word: string) => ({ ...says(text(word)), when: { contains } });
    const { ask } = await played([
      at("[part] γράψε το α\n", "first"),
      at("[part] write b; write c\n", "second"),
      at("[alone]\n", "alone"),
    ]);
    const errand = (id: string, goal: string) =>
      `You do one part of a larger task. Your part is ${id}:\n${goal}\n\nThe whole task:\n> γράψε το α\n> write b`;
    expect((await ask(errand("part-2", "write b; write c"))).text).toContain("second");
    expect((await ask("γράψε το α")).text).toContain("alone");
    expect((await ask(errand("part-1", "γράψε το α"))).text).toContain("first");
  });

  it("plays a task from its beginning again, and still has the first time in its cache", async () => {
    const { server, ask } = await played([says(text("μία φορά"))]);
    const long = "α".repeat(4_000);
    expect((await ask(long)).text).toContain("μία φορά");
    expect((await ask(long)).status).toBe(400);
    await server.again();
    const warm = await ask(long);
    expect(warm.text).toContain("μία φορά");
    expect(usageIn(warm.text).prompt_tokens_details.cached_tokens).toBeGreaterThan(1_024);
    expect(server.calls.map(({ is_recorded }) => is_recorded)).toEqual([true, false, true]);
  });

  it("lets a request wait when all places are taken, and measures the wait", async () => {
    const pace = { answer_ms: 120, token_ms: 0, at_once: 1, slower: 0 };
    const { server, ask } = await played(
      ["a", "b", "c"].map((word) => says(text(word))),
      { pace },
    );
    await Promise.all([ask("1"), ask("2"), ask("3")]);
    const waits = server.calls.map(({ waited_ms }) => waited_ms).sort((a, b) => a - b);
    // Only a lower bound: another program can make this computer slower, and never faster.
    expect(waits[1]).toBeGreaterThanOrEqual(100);
    expect(waits[2]).toBeGreaterThanOrEqual(200);
  });

  it("is slower for all when several ask at once", async () => {
    const pace = { answer_ms: 100, token_ms: 0, at_once: 4, slower: 1 };
    const { server, ask } = await played([says(text("a")), says(text("b"))], { pace });
    await Promise.all([ask("1"), ask("2")]);
    expect(Math.max(...server.calls.map(({ answer_ms }) => answer_ms))).toBeGreaterThanOrEqual(190);
  });

  it("takes longer for a long answer, and others can answer meanwhile", async () => {
    const pace = { answer_ms: 0, token_ms: 10, at_once: 2, slower: 0 };
    const { server, ask } = await played([says(text("λ".repeat(120))), says(text("b"))], { pace });
    const [long] = [ask("1")];
    await sleep(100);
    await ask("2");
    const known = server.calls.map(({ usage }) => usage?.completion_tokens);
    // The short one has ended, and the long one is still being written.
    expect(known).toEqual([undefined, 1]);
    await long;
    expect(server.calls[0]?.usage?.completion_tokens).toBe(60);
    expect(server.calls[0]?.answer_ms).toBeGreaterThanOrEqual(590);
  });
});

describe("the recording of a task", () => {
  const PROMPT = "Διόρθωσε το a.py";
  const folderOf = (...files: [string, unknown][]) => {
    const folder = mkdtempSync(join(tmpdir(), "played-"));
    made.push(folder);
    for (const [name, value] of files)
      writeFileSync(join(folder, `${name}.json`), JSON.stringify(value));
    return folder;
  };
  const recorded = (task: string, more: object = {}) => ({
    ...{ format: "played_task/1", task, prompt_sha256: digestOf(PROMPT) },
    ...{ models: { played: [says(text("ναι"))] }, ...more },
  });

  it("is found by the words of the task", () => {
    const other = recorded("other", { prompt_sha256: digestOf("Fix b.py") });
    const found = recordingFor(folderOf(["fix", recorded("fix")], ["other", other]), PROMPT);
    expect(found.task).toBe("fix");
    expect([...found.models.keys()]).toEqual(["played"]);
  });

  it.each([
    [
      "ERR_RECORDING_MISSING",
      "no recording",
      [["fix", recorded("fix", { prompt_sha256: "0".repeat(64) })]],
    ],
    [
      "ERR_RECORDING_INVALID",
      "same words",
      [
        ["a", recorded("a")],
        ["b", recorded("b")],
      ],
    ],
    ["ERR_RECORDING_INVALID", "another task", [["a", recorded("b")]]],
    ["ERR_RECORDING_INVALID", "played_task/1", [["a", { ...recorded("a"), format: "x" }]]],
    ["ERR_RECORDING_INVALID", "no models", [["a", recorded("a", { models: {} })]]],
    [
      "ERR_CASSETTE_CHUNK",
      "type",
      [["a", recorded("a", { models: { m: [{ chunks: [{}], finish: "stop" }] } })]],
    ],
  ] as [string, string, [string, unknown][]][])("is refused with %s: %s", (code, words, files) => {
    expect(() => recordingFor(folderOf(...files), PROMPT)).toThrow(
      expect.objectContaining({ code, message: expect.stringContaining(words) }),
    );
  });
});
