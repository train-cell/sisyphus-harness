/** Messages through the core, against the real kernel: what is kept, what is answered, and what is not (plan §13, H15). */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import type { AnswerRequest } from "../../src/core/gateway.ts";
import { waitingRows } from "../../src/core/outbox.ts";
import { startFakeChannel } from "../support/fake-channel.ts";
import { answerAll, gatewayOn, inbound, TRAITS, workerOn } from "../support/fixtures.ts";
import { contentFiles, openHome, outboxRows, type TestHome } from "../support/kernel.ts";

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

  it("the echo rule alone: a text with the reply marker is an echo under a new ID, and nothing is kept for it", async () => {
    // Only the core's rule is in this path: the socket's own mapping (`mapRaw`) is not, so this fails when the rule is broken.
    const gateway = gatewayOn(home.system);
    const echo = inbound({ message_id: "WA-echo-new", text: `${REPLY_PREFIX}Τα tests πέρασαν` });
    expect(await gateway.receive(echo)).toEqual({ kind: "echo" });
    expect(await unanswered()).toEqual([]);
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

  it("a clock that is set back three hours holds no message back: the one that came before it is answered at once", async () => {
    const clock = new SimClock("2026-12-25T10:00:00Z");
    const gateway = gatewayOn(home.system, { clock });
    expect(await gateway.receive(inbound())).toEqual({ kind: "kept" });
    clock.set("2026-12-25T07:00:00Z");
    await answerAll(gateway);
    expect(await replies()).toHaveLength(1);
    expect(await unanswered()).toEqual([]);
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
    // The person of the list hears nothing, and the log of the program says that a message was closed.
    expect(stricter.events).toEqual([
      {
        what: "message_refused",
        code: "unknown_sender",
        detail: expect.stringMatching(/^[0-9a-f]+$/),
      },
    ]);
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

  it("says what it could not read, and begins no task for it: an edit, a picture and a text without a word", async () => {
    const asked: string[] = [];
    const gateway = gatewayOn(home.system, {
      answer: async ({ text }) => {
        asked.push(text);
        return "done";
      },
    });
    const wordless = { text: undefined };
    await gateway.receive(inbound({ ...wordless, message_id: "in-1", kind: "edited" }));
    await gateway.receive(inbound({ ...wordless, message_id: "in-2", kind: "unread" }));
    await gateway.receive(inbound({ message_id: "in-3", text: " \n" }));
    await answerAll(gateway);
    const parts = (await replies()).map((reply) => reply.parts[0] ?? "");
    expect(parts[0]).toMatch(/Μετράει ό,τι έγραψες στην αρχή[\s\S]*What you wrote first counts/);
    for (const part of [parts[1], parts[2]])
      expect(part).toMatch(/Δεν μπόρεσα να διαβάσω[\s\S]*I could not read this message/);
    expect(asked).toEqual([]);
  });

  it("a message over the limit of the minute waits for the next one, loses nothing and keeps its order, and that is told once", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const gateway = gatewayOn(home.system, {
      ...{ rules: { max_replies_per_minute: 2 }, clock },
      answer: async ({ text }) => text,
    });
    const words = ["ένα", "two", "τρία", "four", "πέντε"].map((word) => `#harness ${word}`);
    for (const [at, text] of words.entries())
      await gateway.receive(inbound({ message_id: `m-${at}`, text }));
    const answered = async () =>
      (await replies()).map(({ parts }) => parts.join("").slice(REPLY_PREFIX.length));
    await answerAll(gateway);
    // Looking again in the same minute makes no answer, and says nothing new.
    await answerAll(gateway);
    expect([await answered(), (await unanswered()).length]).toEqual([words.slice(0, 2), 3]);
    expect(gateway.events.map(({ what, code }) => [what, code])).toEqual([
      ["limit_reached", "ERR_REPLY_LIMIT"],
    ]);
    clock.advance(60_000);
    await answerAll(gateway);
    expect([await answered(), (await unanswered()).length]).toEqual([words.slice(0, 4), 1]);
    clock.advance(60_000);
    await answerAll(gateway);
    expect([await answered(), await unanswered()]).toEqual([words, []]);
  });

  it("a flood in one chat takes the limit from no other chat: each gets its turn, minute after minute", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const gateway = gatewayOn(home.system, {
      ...{ rules: { max_replies_per_minute: 1 }, clock },
      answer: async () => "ok",
    });
    const say = (chat_id: string, number: number) =>
      gateway.receive(inbound({ chat_id, message_id: `${chat_id}-${number}` }));
    for (let number = 0; number < 12; number += 1) await say("flood", number);
    await answerAll(gateway);
    for (const chat of ["α", "b", "γ", "d", "ε"]) await say(chat, 0);
    for (let minute = 0; minute < 6; minute += 1) {
      clock.advance(60_000);
      // More floods, so that there is never a minute without one.
      await say("flood", 100 + minute);
      await answerAll(gateway);
    }
    const order = (await replies()).map(({ chat_id }) => chat_id);
    expect(order).toEqual(["flood", "α", "b", "γ", "d", "ε", "flood"]);
  });

  it("a program that writes again after each answer takes no turn of another chat", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const gateway = gatewayOn(home.system, {
      ...{ rules: { max_replies_per_minute: 2 }, clock },
      answer: async () => "ok",
    });
    let written = 0;
    const program = () => {
      written += 1;
      return gateway.receive(inbound({ chat_id: "program", message_id: `p-${written}` }));
    };
    const order = async () => (await replies()).map(({ chat_id }) => chat_id);
    // It is alone at first, and then never has more than this one message.
    const minuteOver = async () => {
      await answerAll(gateway);
      if ((await order()).filter((chat) => chat === "program").length === written) await program();
      clock.advance(30_000);
    };
    await program();
    await minuteOver();
    await minuteOver();
    for (const number of [1, 2, 3])
      await gateway.receive(inbound({ chat_id: "κάτοχος", message_id: `o-${number}` }));
    for (let half = 0; half < 6; half += 1) await minuteOver();
    expect((await order()).slice(2)).toEqual([1, 2, 3].flatMap(() => ["κάτοχος", "program"]));
  });

  it("many of the longest messages stop nobody, and reading them leaves nothing behind in the store", async () => {
    const clock = new SimClock("2026-12-24T07:00:00Z");
    const answered: string[] = [];
    const gateway = gatewayOn(home.system, {
      ...{ rules: { max_replies_per_minute: 2 }, clock },
      answer: async ({ text }) => {
        answered.push(text.slice(0, 12));
        return "ok";
      },
    });
    // Together more than a line of the kernel can hold.
    for (let number = 0; number < 120; number += 1)
      await gateway.receive(
        inbound({
          chat_id: "long",
          message_id: `l-${number}`,
          text: `#site ${number} ${"ά".repeat(19_000)}`,
        }),
      );
    await gateway.receive(inbound({ chat_id: "other", message_id: "other", text: "#site other" }));
    await answerAll(gateway);
    expect(answered).toEqual([expect.stringMatching(/^#site 0 /), "#site other"]);
    expect(await unanswered()).toHaveLength(119);
    expect(contentFiles(home.home)).toEqual([]);
  });

  it("four chats that never stop writing do not keep a fifth one waiting", async () => {
    const gateway = gatewayOn(home.system, { answer: async () => "ok" });
    for (let number = 0; number < 3; number += 1)
      for (const chat_id of ["1", "2", "3", "4"])
        await gateway.receive(inbound({ chat_id, message_id: `${chat_id}-${number}` }));
    await gateway.receive(inbound({ chat_id: "ε", message_id: "late" }));
    await answerAll(gateway);
    const order = (await replies()).map(({ chat_id }) => chat_id);
    expect(order).toHaveLength(13);
    expect(order.indexOf("ε")).toBeLessThan(8);
  });

  it("no stored secret of the owner reaches the outbox or the channel, also when a cut would go through it", async () => {
    // Made here, and it opens nothing. Its spaces are where an answer is cut.
    const secret = ["correct", "horse", "μπαταρία", 'st"ap\\le', "again"].join(" ");
    await home.owner.call("trust.secret_set", { name: "provider.demo", value: secret });
    const channel = await startFakeChannel();
    try {
      const traits = { ...TRAITS, most: 40 };
      const answer = async () => `Στο .env γράφει ${secret} και τίποτε άλλο, nothing else.`;
      const gateway = gatewayOn(home.system, { traits, answer });
      await gateway.receive(inbound());
      await answerAll(gateway);
      await workerOn(home.system, channel).drain();
      const said = channel.arrived().map(({ text }) => text.slice(REPLY_PREFIX.length));
      expect(said.length).toBeGreaterThan(1);
      expect(said.join(" ")).toContain("***");
      const kept = outboxRows(home.home).join("\n");
      for (const word of secret.split(" ")) {
        expect(said.join(" ")).not.toContain(word);
        expect(kept).not.toContain(word);
      }
      expect(said.join(" ").replace(/\s+/g, " ")).toMatch(
        /^Στο .env γράφει \*\*\*.*nothing else\.$/,
      );
    } finally {
      await channel.close();
    }
  });

  it("a wrong project name behind the mention is asked about, and nothing is done in the project of the chat", async () => {
    const routed: string[] = [];
    const group = { channel: "mock", account: "assistant-1", chat_id: "group-7" };
    const gateway = gatewayOn(home.system, {
      rules: { groups_enabled: true, allowed_groups: ["group-7"] },
      bindings: [{ ...group, project_id: "harness" }],
      answer: async ({ project_id, text }) => {
        routed.push(`${project_id}: ${text}`);
        return "ok";
      },
    });
    const texts = [
      "@assistant #sit delete the old pages",
      "#sit @assistant σβήσε τις παλιές σελίδες",
      "@Assistant, #site σβήσε τις παλιές σελίδες",
    ];
    for (const [at, text] of texts.entries())
      await gateway.receive(
        inbound({ chat_id: "group-7", chat_kind: "group", message_id: `g-${at}`, text }),
      );
    await answerAll(gateway);
    expect(routed).toEqual([`site: ${texts[2]}`]);
    const said = (await replies()).map(({ parts }) => parts.join(""));
    expect(said[0]).toContain("which project");
    expect(said[1]).toContain("ποιο έργο");
  });

  it("the owner who writes to themself from the same account gets an answer, and what they write to others gets none", async () => {
    const own = { sender_id: "assistant-1", chat_id: "assistant-1" };
    const rules = {
      ...{ allowed_senders: ["assistant-1"], groups_enabled: true },
      allowed_groups: ["group-7"],
    };
    const gateway = gatewayOn(home.system, { rules, answer: async () => "έτοιμο" });
    expect(await gateway.receive(inbound(own))).toEqual({ kind: "kept" });
    await answerAll(gateway);
    const [reply] = await replies();
    expect(reply).toMatchObject({ chat_id: "assistant-1", parts: [`${REPLY_PREFIX}έτοιμο`] });
    // What comes back of our answer is known by its text or by its ID, and never begins a loop.
    const back = { ...own, text: reply?.parts[0], message_id: "3EB0C431" };
    expect(await gateway.receive(inbound(back))).toEqual({ kind: "echo" });
    const named = { ...own, text: "έτοιμο", message_id: "hx-1/0" };
    expect(await gateway.receive(inbound(named))).toEqual({ kind: "echo" });
    // The same account writes to a friend. The harness has nothing to say there.
    const friend = { ...own, chat_id: "friend-1", message_id: "to-a-friend" };
    expect(await gateway.receive(inbound(friend))).toEqual({
      kind: "refused",
      reason: "own_message_to_others",
    });
    const group = { ...own, chat_id: "group-7", chat_kind: "group", text: "@assistant #site go" };
    expect(await gateway.receive(inbound({ ...group, message_id: "in-group" }))).toEqual({
      kind: "kept",
    });
    await answerAll(gateway);
    expect((await replies()).map(({ chat_id }) => chat_id)).toEqual(["assistant-1", "group-7"]);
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
    // The place is taken, so the next message waits for the next minute.
    await gateway.receive(inbound({ message_id: "in-2" }));
    await answerAll(gateway);
    expect([tries, (await replies()).length, (await unanswered()).length]).toEqual([3, 1, 1]);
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
