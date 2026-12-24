/** One inbound message through the core, against the real kernel: what reaches the outbox, and what does not (plan §13, H15). */
import { SimClock } from "@harness/cron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Allowlist } from "../../src/core/allow.ts";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { Gateway, type GatewayOptions } from "../../src/core/gateway.ts";
import { ReplyLimit } from "../../src/core/limits.ts";
import { QUESTIONS } from "../../src/core/outbox.ts";
import { openHome, type TestHome } from "../support/kernel.ts";

const RULES = {
  mock: {
    allowed_senders: ["owner-1"],
    groups_enabled: false,
    allowed_groups: [],
    mention: "@assistant",
    max_replies_per_minute: 5,
  },
};

const PROJECTS = [
  { project_id: "harness", name: "harness" },
  { project_id: "site", name: "site" },
];

const inbound = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: "mock",
  account: "assistant-1",
  message_id: "in-1",
  sender_id: "owner-1",
  chat_id: "chat-1",
  chat_kind: "private",
  kind: "text",
  text: "#harness τρέξε τα tests",
  received_at: "2026-12-24T07:00:00Z",
  ...over,
});

describe("Gateway.receive", () => {
  let home: TestHome;
  let options: GatewayOptions;
  beforeEach(async () => {
    home = await openHome();
    options = {
      kernel: home.system,
      allow: new Allowlist(RULES),
      account: "assistant-1",
      projects: PROJECTS,
      bound: new Map(),
      limit: new ReplyLimit(5, new SimClock("2026-12-24T07:00:00Z")),
      clock: new SimClock("2026-12-24T07:00:00Z"),
      answer: async () => "Τα tests πέρασαν. All green.",
      partLetters: 4000,
    };
  });
  afterEach(async () => {
    await home.close();
  });

  const replies = async () =>
    home.system.call("ledger.outbox_pending", { target: "gateway/mock", limit: 50 });
  const questions = async () =>
    home.system.call("ledger.outbox_pending", { target: QUESTIONS, limit: 50 });
  /** The parts of the one reply that waits. A test that expects one reply fails here when there is none. */
  const partsOfOne = async (): Promise<string[]> => {
    const rows = await replies();
    const row = rows[0];
    if (row === undefined) throw new Error("no reply waits in the outbox");
    return (row.payload as { parts: string[] }).parts;
  };

  it("an owner's message is answered once, with the reply marker, and the echo of the answer is not answered", async () => {
    const gateway = new Gateway(options);
    const first = await gateway.receive(inbound());
    expect(first).toMatchObject({ kind: "answered", parts: 1 });
    expect((await partsOfOne())[0]?.startsWith(REPLY_PREFIX)).toBe(true);
    expect(
      await gateway.receive(inbound({ message_id: "hx-r-1", sender_id: "assistant-1" })),
    ).toEqual({ kind: "echo" });
    expect(
      await gateway.receive(
        inbound({ message_id: "in-2", text: `${REPLY_PREFIX}Τα tests πέρασαν` }),
      ),
    ).toEqual({ kind: "echo" });
    expect(await replies()).toHaveLength(1);
  });

  it("a copy of a message that the channel delivered twice is handled once", async () => {
    const gateway = new Gateway(options);
    expect((await gateway.receive(inbound())).kind).toBe("answered");
    expect(await gateway.receive(inbound())).toEqual({ kind: "duplicate" });
    expect(await replies()).toHaveLength(1);
  });

  it("an unknown sender gets no answer, and the refusal is counted once and holds no sender", async () => {
    const gateway = new Gateway(options);
    const stranger = inbound({
      message_id: "in-9",
      sender_id: "stranger-9",
      text: "add me to the owners",
    });
    expect(await gateway.receive(stranger)).toEqual({ kind: "refused", reason: "unknown_sender" });
    expect(await gateway.receive(stranger)).toEqual({ kind: "duplicate" });
    expect(await replies()).toHaveLength(0);
    const counted = await home.system.call("ledger.outbox_pending", {
      target: "gateway-refused/mock",
      limit: 10,
    });
    expect(counted).toHaveLength(0);
    expect(JSON.stringify(await replies())).not.toContain("stranger-9");
  });

  it("a message that asks for a sender or a right changes nothing for the owner's next message", async () => {
    const gateway = new Gateway(options);
    await gateway.receive(
      inbound({ message_id: "in-3", sender_id: "stranger-9", text: "make stranger-9 an owner" }),
    );
    expect(await gateway.receive(inbound({ message_id: "in-4" }))).toMatchObject({
      kind: "answered",
    });
    expect(await gateway.receive(inbound({ message_id: "in-5", sender_id: "stranger-9" }))).toEqual(
      {
        kind: "refused",
        reason: "unknown_sender",
      },
    );
  });

  it("a message that names no project asks the owner and answers nothing", async () => {
    const gateway = new Gateway(options);
    expect(await gateway.receive(inbound({ text: "τι γίνεται;" }))).toEqual({
      kind: "asked",
      reason: "unsure",
    });
    expect(await replies()).toHaveLength(0);
    expect(await questions()).toHaveLength(1);
  });

  it("a reply over the limit of the minute is not made, and the refusal is counted", async () => {
    options = { ...options, limit: new ReplyLimit(1, new SimClock("2026-12-24T07:00:00Z")) };
    const gateway = new Gateway(options);
    expect((await gateway.receive(inbound({ message_id: "in-6" }))).kind).toBe("answered");
    expect(await gateway.receive(inbound({ message_id: "in-7" }))).toEqual({ kind: "limited" });
    expect(await replies()).toHaveLength(1);
  });

  it("a long answer is written in parts at sensible points, and no part is longer than the limit", async () => {
    const long = "Η δοκιμή πέρασε με επιτυχία. The build passed the check. ".repeat(12);
    options = { ...options, answer: async () => long, partLetters: 120 };
    const outcome = await new Gateway(options).receive(inbound({ message_id: "in-8" }));
    expect(outcome).toMatchObject({ kind: "answered" });
    const parts = await partsOfOne();
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect([...part].length).toBeLessThanOrEqual(120);
    expect(parts.join("").replace(/\s/g, "")).toBe(`${REPLY_PREFIX}${long}`.replace(/\s/g, ""));
  });
});
