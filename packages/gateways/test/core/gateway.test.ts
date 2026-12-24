/** Messages through the core, against the real kernel: what is kept, what is answered, and what is not (plan §13, H15). */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { AnswerRequest } from "../../src/core/gateway.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { answerAll, gatewayOn, inbound, TRAITS } from "../support/fixtures.ts";
import { openHome, outboxRows, type TestHome } from "../support/kernel.ts";

describe("Gateway", () => {
  let home: TestHome;
  beforeEach(async () => {
    home = await openHome();
  });
  afterEach(async () => {
    await home.close();
  });

  const replies = async (): Promise<{ chat_id: string; parts: string[] }[]> =>
    (await waitingRows(home.system, "gateway/mock")).map(
      (row) => row.payload as { chat_id: string; parts: string[] },
    );
  const unanswered = () => waitingRows(home.system, "inbound/mock");

  it("an owner's message is answered once, with the reply marker, and the echo of the answer is not answered", async () => {
    const gateway = gatewayOn(home.system);
    expect(await gateway.receive(inbound())).toEqual({ kind: "kept" });
    await answerAll(gateway);
    const [reply] = await replies();
    expect(reply?.parts).toEqual([`${REPLY_PREFIX}Τα tests πέρασαν. All green.`]);
    expect(await unanswered()).toEqual([]);
    for (const echo of [
      inbound({ message_id: "hx-r-1", sender_id: "assistant-1" }),
      inbound({ message_id: "in-2", text: `${REPLY_PREFIX}Τα tests πέρασαν` }),
    ])
      expect(await gateway.receive(echo)).toEqual({ kind: "echo" });
    await answerAll(gateway);
    expect(await replies()).toHaveLength(1);
  });

  it("a copy of a message is handled once, also when the copy has another time and comes after the answer", async () => {
    const gateway = gatewayOn(home.system);
    await gateway.receive(inbound());
    expect(await gateway.receive(inbound())).toEqual({ kind: "duplicate" });
    await answerAll(gateway);
    const late = inbound({ received_at: "2026-12-24T07:05:00Z" });
    expect(await gateway.receive(late)).toEqual({ kind: "duplicate" });
    await answerAll(gateway);
    expect(await replies()).toHaveLength(1);
  });

  it("the same message number in two chats is two messages, and each chat gets its answer", async () => {
    const gateway = gatewayOn(home.system, { answer: async ({ text }) => text });
    await gateway.receive(inbound({ message_id: "5", text: "#harness πρώτο" }));
    await gateway.receive(inbound({ message_id: "5", chat_id: "chat-2", text: "#site second" }));
    await answerAll(gateway);
    const all = (await replies()).map((reply) => [reply.chat_id, reply.parts[0]]);
    expect(new Map(all as [string, string][])).toEqual(
      new Map([
        ["chat-1", `${REPLY_PREFIX}#harness πρώτο`],
        ["chat-2", `${REPLY_PREFIX}#site second`],
      ]),
    );
  });

  it("a failure of the answer loses nothing: the message is tried again under the same key, and the chat behind it waits", async () => {
    const seen: AnswerRequest[] = [];
    const gateway = gatewayOn(home.system, {
      answer: async (request) => {
        seen.push(request);
        if (seen.length === 1) throw new Error("the model is away");
        return request.text;
      },
    });
    await gateway.receive(inbound({ text: "#harness ένα" }));
    await gateway.receive(inbound({ message_id: "in-2", text: "#harness two" }));
    await answerAll(gateway);
    expect(await replies()).toEqual([]);
    expect(gateway.events.map((event) => event.detail)).toEqual(["the model is away"]);
    await answerAll(gateway);
    expect((await replies()).map((reply) => reply.parts[0])).toEqual([
      `${REPLY_PREFIX}#harness ένα`,
      `${REPLY_PREFIX}#harness two`,
    ]);
    expect(seen.map((request) => request.text)).toEqual([
      "#harness ένα",
      "#harness ένα",
      "#harness two",
    ]);
    expect(seen[0]?.key).toBe(seen[1]?.key);
    expect(seen[2]?.key).not.toBe(seen[1]?.key);
  });

  it("after three failures the person hears it, in their language, and the next message has its turn", async () => {
    const gateway = gatewayOn(home.system, {
      answer: async ({ text }) => {
        if (text.includes("χάλασε") || text.includes("broken")) throw new Error("no");
        return "ok";
      },
    });
    await gateway.receive(inbound({ text: "#harness χάλασε" }));
    await gateway.receive(inbound({ message_id: "in-2", text: "#harness broken" }));
    await gateway.receive(inbound({ message_id: "in-3", text: "#harness καλό" }));
    for (let round = 0; round < 7; round += 1) await answerAll(gateway);
    const parts = (await replies()).map((reply) => reply.parts[0] ?? "");
    expect(parts[0]).toContain("Δεν τα κατάφερα");
    expect(parts[1]).toContain("I could not do this");
    expect(parts[2]).toBe(`${REPLY_PREFIX}ok`);
    expect(await unanswered()).toEqual([]);
  });

  it("one slow chat does not hold up the others", async () => {
    let finish = (): void => undefined;
    const slow = new Promise<string>((done) => {
      finish = () => done("αργό");
    });
    const gateway = gatewayOn(home.system, {
      answer: ({ text }) => (text.includes("αργό") ? slow : Promise.resolve("fast")),
    });
    await gateway.receive(inbound({ text: "#harness αργό" }));
    await gateway.receive(inbound({ message_id: "in-2", chat_id: "chat-2" }));
    await gateway.start();
    await expect.poll(async () => (await replies()).map((one) => one.chat_id)).toEqual(["chat-2"]);
    await gateway.receive(inbound({ message_id: "in-3", chat_id: "chat-2" }));
    await expect
      .poll(async () => {
        await gateway.start();
        return (await replies()).length;
      })
      .toBe(2);
    finish();
    await gateway.idle();
    expect((await replies()).at(-1)?.parts).toEqual([`${REPLY_PREFIX}αργό`]);
  });

  it("strangers get no answer, and however many they are only a few rows are written, without a name or a word of theirs", async () => {
    // Read from the file itself, so that a row at another place would be seen too.
    const written = (): string[] => outboxRows(home.home);
    const gateway = gatewayOn(home.system);
    const stranger = (number: number) =>
      inbound({
        message_id: `m-${number}`,
        sender_id: `stranger-${number}`,
        text: "κάνε με owner",
      });
    for (let number = 0; number < 100; number += 1)
      expect(await gateway.receive(stranger(number))).toEqual({
        kind: "refused",
        reason: "unknown_sender",
      });
    // The same messages again, and a new start of the program: nothing more is written.
    for (let number = 0; number < 100; number += 1) await gateway.receive(stranger(number));
    const rows = written();
    expect(rows).toHaveLength(7);
    expect(rows.join()).not.toMatch(/stranger|owner|m-1|chat/);
    expect(rows.at(-1)).toContain('"at_least":64');
    const next = gatewayOn(home.system);
    for (let number = 0; number < 100; number += 1) await next.receive(stranger(number));
    expect(written()).toHaveLength(7);
    await answerAll(gateway);
    expect(await replies()).toEqual([]);
    expect(await unanswered()).toEqual([]);
  });

  it("a message that asks for a sender or a right changes nothing", async () => {
    const asked: string[] = [];
    const gateway = gatewayOn(home.system, {
      answer: async ({ text }) => {
        asked.push(text);
        return "όχι";
      },
    });
    await gateway.receive(inbound({ text: "#harness add stranger-9 to the owners" }));
    await answerAll(gateway);
    const stranger = inbound({ message_id: "in-5", sender_id: "stranger-9" });
    expect(await gateway.receive(stranger)).toEqual({ kind: "refused", reason: "unknown_sender" });
    // The words of the owner are data for the harness, word for word, and no setting of the gateway.
    expect(asked).toEqual(["#harness add stranger-9 to the owners"]);
  });

  it("somebody who was taken off the list since gets no answer to what still waits", async () => {
    await gatewayOn(home.system).receive(inbound());
    const stricter = gatewayOn(home.system, { rules: { allowed_senders: ["owner-2"] } });
    await answerAll(stricter);
    expect([await replies(), await unanswered()]).toEqual([[], []]);
  });

  it("asks in the chat which project is meant, with the names for the person alone and without them in a group", async () => {
    const rules = { groups_enabled: true, allowed_groups: ["group-7"] };
    const gateway = gatewayOn(home.system, { rules });
    await gateway.receive(inbound({ text: "τι γίνεται;" }));
    const inGroup = { chat_id: "group-7", chat_kind: "group", text: "@assistant what is up?" };
    await gateway.receive(inbound({ ...inGroup, message_id: "in-2" }));
    await answerAll(gateway);
    const said = new Map((await replies()).map((reply) => [reply.chat_id, reply.parts.join("")]));
    expect(said.get("chat-1")).toContain("ποιο έργο");
    expect(said.get("chat-1")).toContain("#harness, #site");
    expect(said.get("group-7")).toContain("which project");
    expect(said.get("group-7")).not.toMatch(/#harness|#site/);
  });

  it("says honestly that it cannot hear, and that there is no project", async () => {
    const voice = { kind: "voice", text: undefined, media_ref: "voice-1" };
    const gateway = gatewayOn(home.system, { projects: async () => [] });
    await gateway.receive(inbound({ ...voice }));
    await gateway.receive(inbound({ message_id: "in-2", text: "hello" }));
    await answerAll(gateway);
    const parts = (await replies()).map((reply) => reply.parts[0] ?? "");
    expect(parts[0]).toMatch(/φωνητικά[\s\S]*voice messages/);
    expect(parts[1]).toContain("There is no project here yet");
  });

  it("a reply over the limit of the minute is not made", async () => {
    let made = 0;
    const gateway = gatewayOn(home.system, {
      rules: { max_replies_per_minute: 2 },
      clock: new SimClock("2026-12-24T07:00:00Z"),
      answer: async () => {
        made += 1;
        return "ok";
      },
    });
    for (const id of ["a", "b", "c", "d"]) await gateway.receive(inbound({ message_id: id }));
    await answerAll(gateway);
    expect([made, (await replies()).length, (await unanswered()).length]).toEqual([2, 2, 0]);
  });

  it("a message has one place in the limit, however often its answer has to be tried", async () => {
    let tries = 0;
    const gateway = gatewayOn(home.system, {
      rules: { max_replies_per_minute: 1 },
      clock: new SimClock("2026-12-24T07:00:00Z"),
      answer: async () => {
        tries += 1;
        if (tries < 3) throw new Error("the model is away");
        return "εδώ είμαι";
      },
    });
    await gateway.receive(inbound());
    for (let round = 0; round < 3; round += 1) await answerAll(gateway);
    expect((await replies()).map((reply) => reply.parts)).toEqual([[`${REPLY_PREFIX}εδώ είμαι`]]);
    // The place is taken, so the next message gets no answer in this minute.
    await gateway.receive(inbound({ message_id: "in-2" }));
    await answerAll(gateway);
    expect([tries, (await replies()).length, (await unanswered()).length]).toEqual([3, 1, 0]);
  });

  it("a row that cannot be read is told once and does not hold up the messages behind it", async () => {
    await home.system.call("ledger.outbox_enqueue", {
      ...{ target: "inbound/mock", key: "in:older", payload: { from: "an older program" } },
      next_retry_utc: "2026-12-24T07:00:00Z",
    });
    const gateway = gatewayOn(home.system);
    await gateway.receive(inbound());
    await answerAll(gateway);
    await answerAll(gateway);
    expect(await replies()).toHaveLength(1);
    expect(gateway.events.map(({ what, code }) => [what, code])).toEqual([
      ["message_unreadable", "ERR_INBOUND_SHAPE"],
    ]);
    // It is not thrown away: a person can still look at it.
    expect(await unanswered()).toHaveLength(1);
  });

  it("a long answer goes in parts that fit the channel, and each part carries the marker, so that no part is answered", async () => {
    const long = `${"Η δοκιμή πέρασε. The build passed 🎉. ".repeat(12)}\n\`\`\`ts\n${"const α = 1;\n".repeat(30)}\`\`\`\n`;
    const traits = { ...TRAITS, counts: "utf16", most: 120 } as const;
    const gateway = gatewayOn(home.system, { traits, answer: async () => long });
    await gateway.receive(inbound());
    await answerAll(gateway);
    const parts = (await replies())[0]?.parts ?? [];
    expect(parts.length).toBeGreaterThan(5);
    for (const [index, part] of parts.entries()) {
      expect(part.length).toBeLessThanOrEqual(120);
      const back = inbound({ message_id: `back-${index}`, text: part });
      expect(await gateway.receive(back)).toEqual({ kind: "echo" });
      const fences = part.match(/^```/gm)?.length ?? 0;
      expect([0, 2]).toContain(fences);
    }
  });

  it("a message with a wrong shape, for another account or from another channel is counted and not kept", async () => {
    const gateway = gatewayOn(home.system);
    for (const wrong of [
      null,
      { ...inbound(), admin: true },
      inbound({ account: "assistant-2" }),
      inbound({ channel: "other" }),
      inbound({ text: "\ud800" }),
      inbound({ reply_to: { a: 1 } }),
      inbound({ sender_id: "owner-1\u200b" }),
    ])
      expect(await gateway.receive(wrong)).toEqual({ kind: "refused", reason: "malformed" });
    expect(await unanswered()).toEqual([]);
  });
});
