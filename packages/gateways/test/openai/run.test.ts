/** A chat request is a real run, in a program of its own, under the rules of the kernel (plan H9, §6.2, D42). */
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shortId } from "../../../cli/src/runs.ts";
import { hookAt } from "../../../cli/test/support/guards.ts";
import { down, many, Thinking, twoModels } from "../../../cli/test/support/two-models.ts";
import { bash, writes } from "../../../cli/test/support/workshop.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { makeToken } from "../../src/openai/tokens.ts";
import { ApiLab, ask, eventsIn, readUntil, saidIn } from "../support/api.ts";

let lab: ApiLab;
afterEach(async () => {
  await lab.close();
  await closeReplays();
});

const usage = { dialect: "openai", prompt_tokens: 100, completion_tokens: 20, cached_tokens: 40 };
const hello = (more: object = {}): object => ({
  ...says(text("Γεια σου, "), text("hello 🎉.")),
  ...more,
});
/** A model that says its first words and then thinks until the test lets it go on. */
const slow = (thinking: Thinking) => (shop: Parameters<typeof twoModels>[0]) =>
  twoModels(shop, many(says(text("Πρώτα. "), text("Μετά.", 1)), 4), [], { takesTime: thinking });

describe("a chat request without a stream", () => {
  it("is answered in the form of the OpenAI API, with what the run has used", async () => {
    lab = await ApiLab.open([hello({ usage })]);
    const { status, headers, json } = await lab.chat(
      ask("Πες γεια, say hello", {
        ...{ temperature: 0.2, max_tokens: 50, seed: null },
        messages: [{ role: "user", name: "person-1", content: "Πες γεια, say hello" }],
      }),
    );
    const run = await lab.lastRun();
    expect([status, headers.get("content-type")]).toEqual([200, "application/json; charset=utf-8"]);
    expect(json).toEqual({
      id: `chatcmpl-${run.run_id}`,
      object: "chat.completion",
      created: expect.any(Number),
      model: "replay/replay-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Γεια σου, hello 🎉.", refusal: null },
          logprobs: null,
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });
    expect(Math.abs(json.created - Date.now() / 1000)).toBeLessThan(60);
    // What a run cannot keep is named, and not passed over in silence.
    expect(headers.get("x-not-used")).toBe("temperature, max_tokens, messages.name");
    expect(run.contract).toMatchObject({ goal: "Πες γεια, say hello", mode: "ask" });
    expect(await lab.states()).toEqual(["succeeded"]);
    expect(lab.troubles).toEqual([]);
  });

  it("no number is made up when the model does not say how much it used", async () => {
    lab = await ApiLab.open([hello()]);
    expect(Object.keys((await lab.chat(ask("Γεια"))).json)).not.toContain("usage");
  });

  it("the text before and after a tool is two paragraphs, and a tool call of the harness is no call for the client", async () => {
    lab = await ApiLab.open([
      { ...bash("ls"), chunks: [text("Κοιτάζω."), ...bash("ls").chunks] },
      says(text("Έγινε, done.")),
    ]);
    const { json } = await lab.chat(ask("Κοίτα τα αρχεία"));
    expect(json.choices[0]).toMatchObject({
      message: { content: "Κοιτάζω.\n\nΈγινε, done." },
      finish_reason: "stop",
    });
    expect(JSON.stringify(json)).not.toContain("tool_calls");
  });

  it("carries the whole conversation into the goal, the last wish first", async () => {
    lab = await ApiLab.open([hello()]);
    const messages = [
      { role: "system", content: "Απάντα σύντομα." },
      { role: "user", content: [{ type: "text", text: "Πόσο κάνει 1+1;" }] },
      { role: "assistant", content: "2", name: null, refusal: null, tool_calls: [] },
      { role: "user", content: "/etc/hosts: and what is this?" },
    ];
    const { status, headers } = await lab.chat({ model: "auto", messages });
    expect([status, headers.get("x-not-used")]).toEqual([200, null]);
    // A stroke at the beginning would name a command of the project. Here it is only text.
    expect((await lab.lastRun()).contract.goal).toBe(
      "The user says:\n/etc/hosts: and what is this?\n\nThe conversation up to here, for this answer:\n\n[system]\nΑπάντα σύντομα.\n\n[user]\nΠόσο κάνει 1+1;\n\n[assistant]\n2",
    );
  });
});

describe("a chat request with a stream", () => {
  it("sends the text while the run works, in chunks that end with DONE", async () => {
    const thinking = new Thinking();
    lab = await ApiLab.open(slow(thinking));
    const response = await lab.chatRequest(ask("Πες κάτι", { stream: true }));
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const reader = await readUntil(response, "Πρώτα.");
    // The model has not said the rest yet, so nothing was held back until the end.
    expect(await lab.states()).toEqual(["running"]);
    thinking.goOn();
    let rest = "";
    const decoder = new TextDecoder();
    for (let next = await reader.read(); !next.done; next = await reader.read())
      rest += decoder.decode(next.value, { stream: true });
    expect(saidIn(rest)).toContain("Μετά.");
    expect(rest.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("every chunk has the shape that the clients read, and the last one the use when it was asked for", async () => {
    lab = await ApiLab.open([hello({ usage }), hello({ usage })]);
    const body = ask("Γεια", { stream: true, stream_options: { include_usage: true } });
    const events = eventsIn(await (await lab.chatRequest(body)).text());
    const run = await lab.lastRun();
    const base = {
      id: `chatcmpl-${run.run_id}`,
      object: "chat.completion.chunk",
      created: expect.any(Number),
      model: "replay/replay-model",
    };
    const chunk = (delta: object, finish_reason: string | null = null) => ({
      ...base,
      choices: [{ index: 0, delta, logprobs: null, finish_reason }],
      usage: null,
    });
    expect(events[0]).toEqual(chunk({ role: "assistant", content: "", refusal: null }));
    for (const one of events.slice(1, -3))
      expect(one).toEqual(chunk({ content: expect.any(String) }));
    expect(events.at(-3)).toEqual(chunk({}, "stop"));
    expect(events.at(-2)).toEqual({
      ...base,
      choices: [],
      usage: {
        ...{ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });
    expect(events.at(-1)).toBe("[DONE]");
    const without = eventsIn(await (await lab.chatRequest(ask("Γεια", { stream: true }))).text());
    expect(without.some((one) => one !== "[DONE]" && "usage" in one)).toBe(false);
  });
});

describe("the rights of a chat request", () => {
  it("a command that needs a yes ends the request with the question, the API gives no yes, and after that of the person the run goes on", async () => {
    lab = await ApiLab.open([bash("curl http://127.0.0.1:9/x"), says(text("Τελείωσα."))]);
    const { json } = await lab.chat(ask("Κατέβασε το"));
    const code = await lab.shop.questionCode();
    const [{ content }, { run_id }] = [json.choices[0].message, await lab.lastRun()];
    expect(content).toContain("περιμένει το «ναι» σου");
    expect(content).toContain(`approve ${code}`);
    expect(content).toContain(run_id);
    expect(json.choices[0].finish_reason).toBe("stop");
    const { owner } = lab.shop.at;
    const open = await owner.call("trust.approval_list", {});
    expect(open.questions.map(({ approval }) => approval.status)).toEqual(["pending"]);
    expect((await lab.shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    await expect.poll(() => lab.states(), { timeout: 30_000 }).toEqual(["succeeded"]);
  });

  it("a change of a file is such a question, too, and is made after the yes", async () => {
    lab = await ApiLab.open([writes("νέο.txt", "δύο\n"), says(text("Έγινε."))]);
    const { json } = await lab.chat(ask("Γράψε το νέο.txt"));
    const code = await lab.shop.questionCode();
    const { content } = json.choices[0].message;
    expect(content).toContain(`approve ${code}`);
    expect(content).toContain('"νέο.txt" (new, +1)');
    expect(existsSync(lab.shop.inProject("νέο.txt"))).toBe(false);
    expect((await lab.shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    await expect.poll(() => lab.states(), { timeout: 30_000 }).toEqual(["succeeded"]);
    expect(readFileSync(lab.shop.inProject("νέο.txt"), "utf8")).toBe("δύο\n");
  });

  it("a change that nobody can be asked about is not made, and the answer says so", async () => {
    const scene = [writes("νέο.txt", "δύο\n"), says(text("I could not."))];
    lab = await ApiLab.open(scene, { mode: "accept-edits" });
    // Only a hook asks here, and the kernel keeps no question of one.
    const answer = `() => ({ action: "ask", reason: "I read each one" })`;
    await hookAt(lab.shop, { id: "reads", event: "PreToolUse", security: false }, answer);
    expect((await lab.shop.cli(["flags", "set", "hooks.enabled", "on"])).exit).toBe(0);
    const { status, json } = await lab.chat(ask("Write νέο.txt"));
    expect(status).toBe(200);
    const { content } = json.choices[0].message;
    expect(content).toContain("I could not.\n\nThese needed your yes and were not done");
    expect(content).toContain("νέο.txt");
    expect(existsSync(lab.shop.inProject("νέο.txt"))).toBe(false);
    await lab.shop.modelSays([writes("b.txt", "δύο\n"), says(text("Δεν γίνεται."))]);
    const greek = await lab.chat(ask("Κάνε write το b.txt στο project, please"));
    expect(greek.json.choices[0].message.content).toContain("Δεν γίνεται.\n\nΑυτά χρειάζονταν");
  });

  it("the owner chooses the mode and the limits for all requests, and no request can change them", async () => {
    const own = { mode: "accept-edits", words: ["--max-turns=7", "--max-tokens=123456"] };
    lab = await ApiLab.open([writes("νέο.txt", "δύο\n"), says(text("Έγινε."))], own);
    const refused = await lab.chat(ask("Γράψε το νέο.txt", { mode: "accept_edits" }));
    expect([refused.status, refused.json.error.param]).toEqual([400, "mode"]);
    expect(await lab.runs()).toEqual([]);
    expect((await lab.chat(ask("Γράψε το νέο.txt", { max_tokens: 9_000_000 }))).status).toBe(200);
    const { contract } = await lab.lastRun();
    expect(contract.mode).toBe("accept_edits");
    expect(contract.caps).toMatchObject({ max_turns: 7, max_tokens: 123_456 });
    expect(readFileSync(lab.shop.inProject("νέο.txt"), "utf8")).toBe("δύο\n");
  });

  it("a limit that was reached ends the answer with length", async () => {
    lab = await ApiLab.open(many(bash("ls"), 4), { words: ["--max-turns=1"] });
    const { json } = await lab.chat(ask("Κοίτα"));
    expect(json.choices[0].finish_reason).toBe("length");
    expect(await lab.states()).toEqual(["budget_exhausted"]);
  });
});

describe("the end of a chat request", () => {
  it("a caller that goes away ends its run, in both forms", async () => {
    lab = await ApiLab.open(slow(new Thinking()));
    const reader = await readUntil(await lab.chatRequest(ask("Πρώτο", { stream: true })), "Πρώτα.");
    await reader.cancel();
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["cancelled"]);
    const gone = new AbortController();
    const whole = lab.chatRequest(ask("Δεύτερο"), { signal: gone.signal });
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["cancelled", "running"]);
    gone.abort();
    await expect(whole).rejects.toThrow();
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["cancelled", "cancelled"]);
    expect(lab.troubles).toEqual([]);
  });

  it("a caller that goes away before its run has begun leaves nothing that works", async () => {
    // On a busy computer all six are still being stopped at the same time.
    lab = await ApiLab.open(slow(new Thinking()), { options: { atOnce: 6 } });
    for (const ms of [0, 20, 60, 120, 250, 400]) {
      const gone = new AbortController();
      const asked = lab.chatRequest(ask(`Μετά από ${ms}`), { signal: gone.signal });
      setTimeout(() => gone.abort(), ms);
      await expect(asked).rejects.toThrow();
    }
    // The server waits at its end until it has stopped the run of the last one, and the programs of all of them end by themselves.
    await lab.stop();
    await expect.poll(() => lab.workers(), { timeout: 30_000, interval: 200 }).toEqual([]);
    expect((await lab.states()).filter((state) => state !== "cancelled")).toEqual([]);
  });

  it("the same request again is refused while a client counts it as a repeat, and is a new wish without that", async () => {
    lab = await ApiLab.open(slow(new Thinking()), { options: { atOnce: 1 } });
    const again = { headers: { "x-stainless-retry-count": "1" } };
    const leave = async (body: object, count: number): Promise<string> => {
      const gone = new AbortController();
      const asked = lab.chatRequest(body, { signal: gone.signal });
      await expect
        .poll(async () => (await lab.states()).filter((one) => one === "running").length)
        .toBe(1);
      const { run_id } = await lab.lastRun();
      gone.abort();
      await expect(asked).rejects.toThrow();
      expect(await lab.runs()).toHaveLength(count);
      return run_id;
    };
    const wish = ask("Γράψε μία αναφορά, a short one");
    const first = await leave(wish, 1);
    // The repeat comes at once, while the run is still being stopped, and hears how that has ended.
    for (const _ of [1, 2]) {
      const refused = await lab.chatRequest(wish, again);
      expect([refused.status, refused.headers.get("x-should-retry")]).toEqual([409, "false"]);
      const { error } = (await refused.json()) as { error: { code: string; message: string } };
      expect(error.code).toBe("already_begun");
      expect(error.message).toContain(`${first}: it was stopped`);
      expect(error.message).toContain(`watch ${first}`);
    }
    expect(await lab.states()).toEqual(["cancelled"]);
    // A person who asks the same once more wants it once more, and so does another program.
    const second = await leave(wish, 2);
    const { token } = await makeToken(lab.shop.at.owner, "άλλο");
    const theirs = { ...again.headers, authorization: `Bearer ${token}` };
    const gone = new AbortController();
    const busy = lab.chatRequest(wish, { headers: theirs, signal: gone.signal });
    const left = expect(busy).rejects.toThrow();
    await expect.poll(() => lab.states()).toEqual(["cancelled", "cancelled", "running"]);
    // This new wish of the first program finds no place. When its client tries again, that is the first time and no repeat.
    expect((await lab.chat(wish)).status).toBe(429);
    expect((await lab.chatRequest(wish, again)).status).toBe(429);
    gone.abort();
    await left;
    expect(second).not.toBe(first);
  });

  it("a request whose answer was sent and never read is not done a second time", async () => {
    const once = [bash("echo entry >> list.txt"), says(text("Το έγραψα."))];
    lab = await ApiLab.open([...once, ...once], { mode: "accept-edits" });
    const wish = ask("Add μία entry to list.txt");
    const body = JSON.stringify(wish);
    // The program behind this connection stands still: the answer has come to this computer, and nobody looks at it.
    const stalled = connect(lab.port, "127.0.0.1");
    stalled.write(
      `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:${lab.port}\r\nAuthorization: Bearer ${lab.token}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
    await expect.poll(() => stalled.bytesRead, { timeout: 60_000 }).toBeGreaterThan(0);
    stalled.destroy();
    const { run_id } = await lab.lastRun();
    const refused = await lab.chatRequest(wish, { headers: { "x-stainless-retry-count": "1" } });
    expect([refused.status, refused.headers.get("x-should-retry")]).toEqual([409, "false"]);
    expect(await refused.text()).toContain(`${run_id}: it has reached its goal`);
    expect(readFileSync(lab.shop.inProject("list.txt"), "utf8")).toBe("entry\n");
    // Without the counter of the client it is a new wish of a person.
    expect((await lab.chat(wish)).status).toBe(200);
    expect(readFileSync(lab.shop.inProject("list.txt"), "utf8")).toBe("entry\nentry\n");
  });

  it("a run whose log cannot be opened is not left behind, and no client asks for it again by itself", async () => {
    lab = await ApiLab.open([hello(), hello()]);
    const logs = join(lab.shop.at.home, "logs");
    mkdirSync(logs, { recursive: true });
    chmodSync(logs, 0o500);
    try {
      const { status, headers, json } = await lab.chat(ask("Γράψε μια αναφορά"));
      expect([status, json.error.code]).toEqual([503, "service_unavailable"]);
      expect(headers.get("x-should-retry")).toBe("false");
      expect(json.error.message).toContain(shortId(await lab.lastRun()));
      expect(await lab.states()).toEqual(["cancelled"]);
    } finally {
      chmodSync(logs, 0o700);
    }
    expect((await lab.chat(ask("Γράψε μια αναφορά"))).status).toBe(200);
  });

  it("the end of the server ends the runs whose callers wait", async () => {
    lab = await ApiLab.open(slow(new Thinking()));
    const response = await lab.chatRequest(ask("Πες κάτι", { stream: true }));
    const reader = await readUntil(response, "Πρώτα.");
    await lab.stop();
    expect(await lab.states()).toEqual(["cancelled"]);
    await expect(reader.read()).rejects.toThrow();
  });

  it("the end of the server waits for a run that is just beginning, and leaves none behind", async () => {
    lab = await ApiLab.open(slow(new Thinking()));
    const asked = lab.chatRequest(ask("Πες κάτι"));
    const lost = expect(asked).rejects.toThrow();
    await expect.poll(async () => (await lab.runs()).length, { interval: 1 }).toBe(1);
    await lab.stop();
    // Right after it the command gives its connection back, so nothing could stop the run any more.
    expect(await lab.states()).toEqual(["cancelled"]);
    await lost;
  });

  it("a run that fails is an error in both forms, and no client is told to try again by itself", async () => {
    lab = await ApiLab.open(many(down(400), 2));
    const { status, headers, json } = await lab.chat(ask("Γεια"));
    const { run_id } = await lab.lastRun();
    expect([status, headers.get("x-should-retry")]).toEqual([503, "false"]);
    expect(json.error).toMatchObject({ type: "server_error", code: "model_failed", param: null });
    expect(json.error.message).toContain(`watch ${run_id}`);
    const stream = await (await lab.chatRequest(ask("Γεια", { stream: true }))).text();
    expect(eventsIn(stream).at(-1)).toMatchObject({ error: { code: "model_failed" } });
    expect(stream).not.toContain("[DONE]");
  });

  it("when another model takes the task over, the answer is that of the other one", async () => {
    lab = await ApiLab.open((shop) => twoModels(shop, many(down(), 12), [hello({ usage })]));
    const { status, json } = await lab.chat(ask("Πες γεια"));
    expect([status, json.choices?.[0].message.content]).toEqual([200, "Γεια σου, hello 🎉."]);
    expect(await lab.states()).toEqual(["failed", "succeeded"]);
  });

  it("a run that was stopped on this computer is told as that", async () => {
    lab = await ApiLab.open(slow(new Thinking()));
    const asked = lab.chat(ask("Πες κάτι"));
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["running"]);
    expect((await lab.shop.cli(["cancel", "last"])).exit).toBe(0);
    const { status, json } = await asked;
    expect([status, json.error.code]).toEqual([500, "run_cancelled"]);
  });

  it("more runs at once than the limit are told to come back, and a place is free again after one has ended", async () => {
    const thinking = new Thinking();
    lab = await ApiLab.open(slow(thinking), { options: { atOnce: 1 } });
    const first = lab.chat(ask("Πρώτο"));
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["running"]);
    const second = await lab.chat(ask("Δεύτερο"));
    expect([second.status, second.json.error]).toMatchObject([
      429,
      { type: "requests", code: "rate_limit_exceeded" },
    ]);
    thinking.goOn();
    expect((await first).status).toBe(200);
    thinking.goOn();
    expect((await lab.chat(ask("Τρίτο"))).status).toBe(200);
    expect(await lab.states()).toEqual(["succeeded", "succeeded"]);
  });
});

describe("the model and the tools of a chat request", () => {
  it("a model by its name does the run, and one that is not set up is no guess", async () => {
    lab = await ApiLab.open((shop) => twoModels(shop, [], [hello()]));
    const named = await lab.chat({ ...ask("Γεια"), model: "large/replay-model" });
    expect([named.status, named.json.model]).toEqual([200, "large/replay-model"]);
    for (const model of ["gpt-9", "large", "--yes", "large/replay-model "]) {
      const { status, json } = await lab.chat({ ...ask("Γεια"), model });
      expect([status, json.error.code, json.error.param]).toEqual([
        404,
        "model_not_found",
        "model",
      ]);
    }
    expect(await lab.states()).toEqual(["succeeded"]);
  });

  it("the list of models has the automatic one and those that are set up, without the ones outside when nothing may leave", async () => {
    const outside = { id: "far", dialect: "openai", base_url: "https://models.example.com/v1" };
    lab = await ApiLab.open(async (shop) => {
      const { url } = await shop.scene([hello()]);
      const model = { id: "m", context_window: 8_000, max_output_tokens: 1_000 };
      const near = { id: "near", dialect: "openai", base_url: `${url}/v1`, models: [model] };
      shop.models({ default: "near/m", providers: [near, { ...outside, models: [model] }] });
    });
    const list = async () => {
      const { object, data } = (await (await lab.request("/v1/models")).json()) as {
        object: string;
        data: { id: string }[];
      };
      for (const one of data)
        expect(one).toEqual({
          ...{ id: expect.any(String), object: "model", created: expect.any(Number) },
          owned_by: expect.any(String),
        });
      return [object, ...data.map(({ id }) => id)];
    };
    expect(await list()).toEqual(["list", "auto", "near/m", "far/m"]);
    await lab.stop();
    await lab.start({ localOnly: true });
    expect(await list()).toEqual(["list", "auto", "near/m"]);
  });

  it("chooses among the tools of the harness by their names, and gives the run no others", async () => {
    lab = await ApiLab.open(many(hello(), 3));
    const tool = (name: string) => ({ type: "function", function: { name } });
    const kinds = async (more: object) => {
      expect((await lab.chat(ask("Γεια", more))).status).toBe(200);
      return (await lab.lastRun()).contract.tool_classes;
    };
    expect(await kinds({ tools: [tool("read"), tool("bash")] })).toEqual(["read", "shell", "test"]);
    expect(await kinds({ tools: [tool("read")], tool_choice: "none" })).toEqual(["test"]);
    expect(await kinds({ tools: [], tool_choice: "auto" })).toEqual(["test"]);
  });
});
