/** The official client of the OpenAI API, unchanged, talks with our server (plan H9). It is what most programs have inside. */
import { readFileSync, statSync } from "node:fs";
import OpenAI from "openai";
import { afterEach, describe, expect, it } from "vitest";
import { down, many, Thinking, twoModels } from "../../../cli/test/support/two-models.ts";
import { bash } from "../../../cli/test/support/workshop.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { ApiLab } from "../support/api.ts";

let lab: ApiLab;
afterEach(async () => {
  await lab.close();
  await closeReplays();
});

/** Everything as it comes, also how often it tries again. The names of an account are left out, so nothing is taken from the environment. */
const clientOf = ({ port, token }: ApiLab, apiKey = token) =>
  new OpenAI({
    ...{ apiKey, baseURL: `http://127.0.0.1:${port}/v1` },
    ...{ organization: null, project: null },
  });
/**
 * The first request is given up as soon as this is there, and in the same way as when the time of the client is up. A time in seconds would
 * be over before the run has begun, when the computer is busy.
 */
const givesUpOnce = (isThere: () => boolean): typeof fetch => {
  let hasGivenUp = false;
  return async (url, init) => {
    if (hasGivenUp) return fetch(url, init);
    const patience = new AbortController();
    const look = setInterval(() => {
      if (isThere()) patience.abort();
    }, 20);
    try {
      const own = init?.signal ? [init.signal] : [];
      return await fetch(url, { ...init, signal: AbortSignal.any([patience.signal, ...own]) });
    } finally {
      clearInterval(look);
      hasGivenUp = true;
    }
  };
};
const usage = { dialect: "openai", prompt_tokens: 12, completion_tokens: 5, cached_tokens: 4 };
const hello = { ...says(text("Γεια σου, "), text("my friend 🎉.")), usage };
const messages = [
  { role: "developer" as const, content: "Απάντα σύντομα." },
  { role: "user" as const, content: "Πες γεια, please" },
];

describe("the official client", () => {
  it("lists the models and reads a whole answer", async () => {
    lab = await ApiLab.open([hello]);
    const client = clientOf(lab);
    const ids: string[] = [];
    for await (const { id } of client.models.list()) ids.push(id);
    expect(ids).toEqual(["auto", "replay/replay-model"]);
    const { data, response } = await client.chat.completions
      .create({ model: "auto", messages, temperature: 0 })
      .withResponse();
    expect(data.choices[0]?.message.content).toBe("Γεια σου, my friend 🎉.");
    expect(data.choices[0]?.finish_reason).toBe("stop");
    expect(data.usage).toEqual({
      ...{ prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      prompt_tokens_details: { cached_tokens: 4 },
    });
    expect(response.headers.get("x-not-used")).toBe("temperature");
  });

  it("puts a stream together to the same answer", async () => {
    lab = await ApiLab.open([hello]);
    const stream = clientOf(lab).chat.completions.stream({
      ...{ model: "auto", messages },
      stream_options: { include_usage: true },
    });
    let seen = "";
    stream.on("content", (delta) => {
      seen += delta;
    });
    const whole = await stream.finalChatCompletion();
    expect(seen).toBe("Γεια σου, my friend 🎉.");
    expect(whole.choices[0]).toMatchObject({
      message: { role: "assistant", content: "Γεια σου, my friend 🎉." },
      finish_reason: "stop",
    });
    expect(whole.usage?.total_tokens).toBe(17);
  });

  it("knows our errors as its own", async () => {
    lab = await ApiLab.open([hello]);
    const wrong = clientOf(lab, "not-a-token").models.list();
    await expect(wrong).rejects.toBeInstanceOf(OpenAI.AuthenticationError);
    const client = clientOf(lab);
    const other = client.chat.completions.create({ model: "gpt-9", messages });
    await expect(other).rejects.toBeInstanceOf(OpenAI.NotFoundError);
    await expect(other).rejects.toMatchObject({ code: "model_not_found", param: "model" });
    const tool = {
      type: "function" as const,
      function: { name: "read", parameters: { type: "object" } },
    };
    const own = client.chat.completions.create({ model: "auto", messages, tools: [tool] });
    await expect(own).rejects.toBeInstanceOf(OpenAI.BadRequestError);
    await expect(own).rejects.toMatchObject({ param: "tools[0].function.parameters" });
    expect(await lab.runs()).toEqual([]);
  });

  it("does not begin a task again by itself when the run has failed", async () => {
    lab = await ApiLab.open(many(down(400), 6));
    const client = clientOf(lab);
    const whole = client.chat.completions.create({ model: "auto", messages });
    await expect(whole).rejects.toBeInstanceOf(OpenAI.InternalServerError);
    await expect(whole).rejects.toMatchObject({ code: "model_failed" });
    expect(await lab.states()).toEqual(["failed"]);
    const stream = client.chat.completions.stream({ model: "auto", messages });
    await expect(stream.finalChatCompletion()).rejects.toMatchObject({ code: "model_failed" });
    expect(await lab.states()).toEqual(["failed", "failed"]);
  });

  it("does a task once when its answer takes longer than the client waits, and says which run it was", async () => {
    const one = [bash("echo entry >> list.txt"), says(text("Το έγραψα. "), text("Τέλος.", 1))];
    lab = await ApiLab.open(
      (shop) => twoModels(shop, many(one, 4).flat(), [], { takesTime: new Thinking() }),
      { mode: "accept-edits" },
    );
    const list = lab.shop.inProject("list.txt");
    // The shell makes the file a moment before it writes, so an empty one is not enough.
    const isWritten = () => (statSync(list, { throwIfNoEntry: false })?.size ?? 0) > 0;
    const client = clientOf(lab).withOptions({ fetch: givesUpOnce(isWritten) });
    const wish = {
      model: "auto",
      messages: [{ role: "user" as const, content: "Γράψε μία entry" }],
    };
    const error = await client.chat.completions.create(wish).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(OpenAI.ConflictError);
    const run = await lab.lastRun();
    expect(error).toMatchObject({ code: "already_begun", type: "invalid_request_error" });
    expect((error as Error).message).toContain(`${run.run_id}: it was stopped`);
    expect(readFileSync(list, "utf8")).toBe("entry\n");
    expect((await lab.states()).filter((state) => state !== "cancelled")).toEqual([]);
  });

  it("ends the run when the program that uses it stops the stream", async () => {
    const takesTime = new Thinking();
    lab = await ApiLab.open((shop) =>
      twoModels(shop, [says(text("Πρώτα. "), text("Μετά.", 1))], [], { takesTime }),
    );
    const stream = await clientOf(lab).chat.completions.create({
      ...{ model: "auto", messages },
      stream: true,
    });
    for await (const { choices } of stream) if (choices[0]?.delta.content) break;
    await expect.poll(() => lab.states(), { timeout: 20_000 }).toEqual(["cancelled"]);
  });
});
