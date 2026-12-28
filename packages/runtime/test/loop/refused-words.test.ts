/** When a run ends because of its provider, the record has the words of the provider, for the person who has to do something about it. */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeRawServers, rawServer } from "../support/raw-server.ts";
import { adapterFor, closeReplays, DIALECTS, replay, says, text } from "../support/replay.ts";
import { begun, over, responsesSse } from "../support/responses-server.ts";
import { closePlaces, closeTasks, lines, payloads, run } from "../support/task.ts";

afterEach(closeReplays);
afterEach(closeRawServers);
afterEach(closePlaces);
afterAll(closeTasks);

const refusal = (status: number, message: string) => ({
  chunks: [],
  finish: { error: { status, message } },
});

/** What the record says after a server has answered with this body to everything. */
async function endedWith(status: number, body: string) {
  const server = await rawServer({ status, headers: { "content-type": "text/html" }, body });
  const { events } = await run(adapterFor("openai", server.url));
  return payloads(events, "refused");
}

describe.each(DIALECTS)("a provider that refuses, through %s", (dialect) => {
  it("is quoted before the end of the run, with the number of its answer", async () => {
    const message = `The value "ζζ" is not supported,\n  use \u001b[31m"low"`;
    const { adapter } = await replay(dialect, [refusal(400, message)]);
    const ran = await run(adapter);
    expect(ran.receipt.state_reason).toBe("provider_refused");
    expect(payloads(ran.events, "refused")).toEqual([
      {
        ...{ phase: "refused", turn: 1, reason: "provider_refused", status: 400 },
        said: 'The value "ζζ" is not supported, use \u001b[31m"low"',
      },
    ]);
    expect(lines(ran.events).slice(-2)).toEqual([
      "status refused",
      expect.stringContaining("failed"),
    ]);
  });

  it("is not quoted when another try has gone through", async () => {
    const { adapter } = await replay(dialect, [refusal(529, "busy"), says(text("Έτοιμο"))]);
    const ran = await run(adapter);
    expect(ran.receipt.terminal_state).toBe("succeeded");
    expect(payloads(ran.events, "refused")).toEqual([]);
  });

  it("is quoted without the credentials that it repeats", async () => {
    const { adapter } = await replay(dialect, [refusal(401, "The key abc-123 is wrong.")]);
    const ran = await run(adapter, { redact: (words) => words.replace("abc-123", "[removed]") });
    const [refused] = payloads(ran.events, "refused");
    expect(refused?.said).toBe("The key [removed] is wrong.");
  });
});

describe("what is no word of a provider", () => {
  it("a page for a browser is left out, and the number stays", async () => {
    const page = "<!DOCTYPE html><html><style>a{}</style>Bad gateway</html>";
    expect(await endedWith(403, page)).toEqual([
      { phase: "refused", turn: 1, reason: "provider_refused", status: 403 },
    ]);
  });

  it("nothing at all is nothing", async () => {
    expect((await endedWith(403, ""))[0]).not.toHaveProperty("said");
  });

  it("a long text is cut", async () => {
    const [refused] = await endedWith(403, JSON.stringify({ detail: "όχι ".repeat(1_000) }));
    expect(String(refused?.said)).toMatch(/^όχι όχι .*…$/u);
    expect([...String(refused?.said)]).toHaveLength(400);
  });

  it("a server that is not there has said nothing", async () => {
    const { adapter, server } = await replay("openai", [says(text("ναι"))]);
    await server.close();
    const settings = { retry: { max_attempts: 0, backoff_base_ms: 1, retry_on: [] } };
    const { events, receipt } = await run(adapter, { settings });
    expect(receipt.state_reason).toBe("provider_unreachable");
    expect(payloads(events, "refused")).toEqual([]);
  });

  it("an answer that broke off has no reason, and its words are those of the client", async () => {
    const { adapter } = await replay("openai", [{ chunks: [text("Διαβ")], finish: "cut" }]);
    const settings = { retry: { max_attempts: 0, backoff_base_ms: 1, retry_on: [] } };
    const { events, receipt } = await run(adapter, { settings });
    expect(receipt.state_reason).toBe("answer_cut");
    expect(payloads(events, "refused")).toEqual([]);
  });
});

describe("a refusal that has no number of its own", () => {
  it("in the middle of a stream is quoted too", async () => {
    const error = { code: "invalid_prompt", message: "This prompt was flagged." };
    const server = await rawServer({ body: responsesSse([begun, over("failed", { error })]) });
    const { events, receipt } = await run(adapterFor("openai-responses", server.url));
    expect(receipt.state_reason).toBe("provider_stopped");
    expect(payloads(events, "refused")).toMatchObject([
      { reason: "provider_stopped", said: expect.stringContaining("This prompt was flagged.") },
    ]);
  });
});
