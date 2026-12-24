/**
 * A real SIGKILL at each point, in real processes (plan Appendix A, §13, build gate M6: no duplicate and no loss after a crash). The program
 * is killed at the point, then started again, and must finish with exactly one copy of everything.
 */
import { runProgram, runUntilFault } from "@harness/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../src/core/echo.ts";
import { replyKey, waitingRows } from "../../src/core/outbox.ts";
import { type FakeChannel, startFakeChannel } from "../support/fake-channel.ts";
import { CHANNEL, enqueue, inbound, programEnv, reply, WORKER } from "../support/fixtures.ts";
import { openHome, type TestHome } from "../support/kernel.ts";
import { POINTS } from "../support/points.ts";

let home: TestHome;
let channel: FakeChannel;
beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
});
afterEach(async () => {
  await channel.close();
  await home.close();
});
const program = (file: string, more: Record<string, string> = {}) => ({
  command: process.execPath,
  args: [file],
  env: { ...programEnv(home.home, channel, "under-test"), ...more },
});
const part = (name: string, index = 0): string => `${replyKey(name)}/${index}`;
const keys = (): string[] => channel.arrived().map((item) => item.key);
const leftovers = async (): Promise<string[]> => {
  const targets = ["inbound/mock", "gateway/mock", "gateway-try/mock", "owner/question"];
  const rows = await Promise.all(targets.map((target) => waitingRows(home.system, target)));
  return rows.flat().map((row) => row.idempotency_key);
};

describe("a kill at each point of a send", () => {
  for (const point of Object.keys(POINTS).filter((name) => name.startsWith("gateway.send."))) {
    it(`a kill at ${point} loses nothing and doubles nothing`, async () => {
      await enqueue(home.system, reply("k1", "chat-1", ["Πρώτο"]));
      await enqueue(home.system, reply("k2", "chat-1", ["Second"]));
      const killed = await runUntilFault({ ...program(WORKER), fault: point });
      expect(killed).toMatchObject({ signal: "SIGKILL" });
      expect((await runProgram(program(WORKER))).exitCode).toBe(0);
      expect(keys()).toEqual([part("k1"), part("k2")]);
      expect(await leftovers()).toEqual([]);
    });
  }

  it("a kill between two parts of one reply sends the part that is missing and no other", async () => {
    await enqueue(home.system, reply("parts", "chat-1", ["one", "δύο", "three"]));
    await runUntilFault({ ...program(WORKER), fault: "gateway.send.after-send:2" });
    expect(keys()).toEqual([part("parts"), part("parts", 1)]);
    expect((await runProgram(program(WORKER))).exitCode).toBe(0);
    expect(keys()).toEqual([part("parts"), part("parts", 1), part("parts", 2)]);
  });

  it("a kill while a send is on its way asks the owner when the channel cannot tell, and sends nothing on a guess", async () => {
    channel.cannotTell(true);
    await enqueue(home.system, reply("way", "chat-1", ["στον δρόμο"]));
    await runUntilFault({ ...program(WORKER), fault: "gateway.send.after-send" });
    const again = await runProgram(program(WORKER));
    expect(JSON.parse(again.stdout)).toEqual({ acked: 0, sent: 0, asked: 1 });
    expect(keys()).toEqual([part("way")]);
  });

  it("two programs at once send each part once", async () => {
    for (let number = 0; number < 12; number += 1)
      await enqueue(home.system, reply(`t${number}`, `chat-${number % 3}`, ["ένα", "two"]));
    const both = await Promise.all(
      ["one", "two"].map((owner) => runProgram(program(WORKER, { GW_OWNER: owner }))),
    );
    expect(both.map((end) => end.exitCode)).toEqual([0, 0]);
    expect(keys()).toHaveLength(24);
    expect(new Set(keys()).size).toBe(24);
  });
});

describe("a kill at each point between a message and its answer", () => {
  for (const point of Object.keys(POINTS).filter((name) => name.startsWith("gateway."))) {
    it(`a kill at ${point} answers each message once`, async () => {
      channel.push(inbound({ message_id: "5", text: "#harness πρώτο" }));
      channel.push(inbound({ message_id: "5", chat_id: "chat-2", text: "#site second" }));
      channel.push(inbound({ message_id: "6", text: "#harness τρίτο" }));
      const env = { GW_REPLIES: "3" };
      const killed = await runUntilFault({ ...program(CHANNEL, env), fault: `${point}:2` });
      expect(killed).toMatchObject({ signal: "SIGKILL" });
      const again = await runProgram(program(CHANNEL, env));
      expect([again.exitCode, again.stderr]).toEqual([0, ""]);
      const said = (chat: string): string[] =>
        channel
          .arrived()
          .filter((item) => item.chat_id === chat)
          .map((item) => item.text);
      expect(said("chat-1")).toEqual([
        `${REPLY_PREFIX}Έγινε: #harness πρώτο`,
        `${REPLY_PREFIX}Έγινε: #harness τρίτο`,
      ]);
      expect(said("chat-2")).toEqual([`${REPLY_PREFIX}Έγινε: #site second`]);
      expect(await leftovers()).toEqual([]);
    });
  }

  it("a kernel that dies and comes back is no reason to stop: the channel goes on by itself", async () => {
    channel.push(inbound({ message_id: "1", text: "#harness ένα" }));
    const running = runProgram(program(CHANNEL, { GW_REPLIES: "2" }));
    await expect.poll(() => channel.arrived().length, { timeout: 20_000 }).toBe(1);
    await home.crashAndRestart();
    channel.push(inbound({ message_id: "2", text: "#harness two" }));
    await expect.poll(() => channel.arrived().length, { timeout: 20_000 }).toBe(2);
    expect((await running).exitCode).toBe(0);
    expect(channel.arrived().map((item) => item.text)).toEqual([
      `${REPLY_PREFIX}Έγινε: #harness ένα`,
      `${REPLY_PREFIX}Έγινε: #harness two`,
    ]);
  });
});
