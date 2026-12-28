/**
 * The four ways in which a yes can come: a command in a terminal, the page of this computer, the page of a paired phone and the owner's messenger
 * (plan §18 G:M6#2, §6.2, §13, D67). All of them stand open at once in front of one kernel, and a yes that is wrong, old, used, for another text or from
 * somebody else is refused by each. What counts is the record of the kernel and not the words of the answer. The local API has no such way
 * (`packages/gateways/test/core/gateway.test.ts`).
 * stands in: the servers of WhatsApp, by the played transport and the fake channel, because no test may reach the real ones.
 */
import { setTimeout as pause } from "node:timers/promises";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { WebServer } from "../../../bff/src/server.ts";
import type { Decided, OpenApprovals, Question } from "../../../bff/src/wire.ts";
import { Phone, testCertificate, typeWords } from "../../../bff/test/support/home.ts";
import { Lab } from "../../../bff/test/support/lab.ts";
import {
  type Answer,
  Browser,
  closeServers,
  codeOf,
  dataOf,
} from "../../../bff/test/support/web.ts";
import { makeCard } from "../../../gateways/test/whatsapp/cards.ts";
import { OTHER_ID, OwnerPhone } from "../support/owner-phone.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const certificate = testCertificate();
const home = { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key };
const WAIT = { timeout: 60_000 };

let messenger: OwnerPhone;
let server: WebServer;
let page: Browser;
let phone: Phone;
let commands = 0;

/** Pairs a phone at a server, as its owner does it there. */
async function paired(at: WebServer, by: Browser): Promise<Phone> {
  const { words } = dataOf<{ words: string }>(
    await by.post("/devices/pair", { acts_for_owner: true }),
  );
  return new Phone(at, certificate, await typeWords(at, certificate, words));
}

beforeEach(async () => {
  messenger = await OwnerPhone.open();
  onTestFinished(closeServers);
  await messenger.pairs();
  await messenger.starts();
  server = await Lab.in(messenger.shop.at).serve({ home });
  page = await Browser.signIn(server);
  phone = await paired(server, page);
});

/** What the person has in front of them for one question, over all four ways. */
interface Shown {
  readonly question: Question;
  readonly run_id: string;
  /** The number that the messenger has given it. */
  readonly number: string;
}

/** A question of a run, once its card has come to the messenger. */
async function asked(command: string, lifeMs?: number): Promise<Shown> {
  const { approval_id, short_code, run_id } = await makeCard(messenger.shop.at, command, lifeMs);
  const { questions } = await page.read<OpenApprovals>("/approvals");
  const question = questions.find((one) => one.approval_id === approval_id);
  if (question === undefined) throw new Error("the page does not show the question");
  const card = () => messenger.channel.arrived().find(({ text }) => text.includes(short_code));
  await expect.poll(card, WAIT).toBeDefined();
  return { question, run_id, number: /SIS-\d+/u.exec(card()?.text ?? "")?.[0] ?? "" };
}

const over = (answer: Answer) =>
  answer.status === 200 ? dataOf<Decided>(answer).status : codeOf(answer);
const yes = ({ decision_revision, payload_sha256 }: Question) => {
  commands += 1;
  return {
    command_id: `four-ways-${commands}`,
    expected_revision: decision_revision,
    payload_sha256,
  };
};

/** Says yes to `to` with what somebody has read in `read`, and gives what they hear. */
const WAYS = {
  terminal: async (_to: Shown, read: Shown) => {
    const { exit, err, out } = await messenger.shop.cli([
      "approve",
      read.question.short_code,
      "--yes",
    ]);
    return `${exit} ${out}${err}`;
  },
  page: async (to: Shown, read: Shown) =>
    over(await page.post(`/approvals/${to.question.approval_id}/approve`, yes(read.question))),
  phone: async (to: Shown, read: Shown) =>
    over(
      await phone.ask("POST", `/approvals/${to.question.approval_id}/approve`, yes(read.question)),
    ),
  messenger: (to: Shown, read: Shown) =>
    messenger.asks(`approve ${to.number} ${read.question.short_code}`),
} as const;
type Way = keyof typeof WAYS;
const NAMES = Object.keys(WAYS) as Way[];

/** What the kernel has of a question: open, or how it ended and over which surface. */
async function inKernel({ question, run_id }: Shown): Promise<string> {
  const { system } = messenger.shop.at;
  const { approvals } = await system.call("run.review", { run_id });
  const given = approvals.answers.find((one) => one.approval_id === question.approval_id);
  return given === undefined ? "no answer" : `${given.status} ${given.surface}`;
}

it.each(NAMES)("a yes that was given over one way is used up for all four: %s", async (first) => {
  const one = await asked(`echo ${first} > once.txt`);
  await WAYS[first](one, one);
  const taken = await inKernel(one);
  expect(taken).toMatch(/^approved /u);
  for (const way of NAMES) {
    const heard = await WAYS[way](one, one);
    expect([way, heard]).not.toEqual([way, "approved"]);
    expect([way, await inKernel(one)]).toEqual([way, taken]);
  }
});

it("a yes that comes too late counts over none of them", async () => {
  const late = await asked("echo late > late.txt", 4_000);
  await pause(Math.max(0, Date.parse(late.question.expires_at_utc) - Date.now()) + 200);
  for (const way of NAMES) {
    const heard = await WAYS[way](late, late);
    expect([way, heard]).not.toEqual([way, "approved"]);
    expect([way, await inKernel(late)]).not.toEqual([way, expect.stringMatching(/^approved/u)]);
  }
});

it("a yes for one text does not count for another, and the one that was read is not taken for it", async () => {
  const read = await asked("cp a b");
  const other = await asked("cp a b && rm a");
  // In a terminal the code is all that there is, so there it says which question is meant.
  for (const way of NAMES.filter((name) => name !== "terminal")) {
    const heard = await WAYS[way](other, read);
    expect([way, heard]).not.toEqual([way, "approved"]);
    expect([way, await inKernel(other), await inKernel(read)]).toEqual([
      way,
      "no answer",
      "no answer",
    ]);
  }
  expect(await WAYS.terminal(other, read)).toMatch(/^0 /u);
  expect([await inKernel(other), await inKernel(read)]).toEqual(["no answer", "approved tui"]);
});

it("a yes of somebody else counts over none of them: another home, another person, and a device that was taken back", async () => {
  const mine = await asked("echo mine > mine.txt");
  const elsewhere = await Lab.open();
  onTestFinished(() => elsewhere.close());
  const there = await elsewhere.serve({ home });
  await elsewhere.run("run-there");
  const question = await elsewhere.question("run-there", "echo mine > mine.txt");
  const theirs: Shown = { question, run_id: "run-there", number: mine.number };
  for (const way of NAMES) {
    const heard = await WAYS[way](way === "messenger" ? theirs : { ...mine, question }, theirs);
    expect([way, heard]).not.toEqual([way, "approved"]);
    expect([way, await inKernel(mine)]).toEqual([way, "no answer"]);
  }
  // The phone of another home, at the door of this one: its key is for the listener of its own.
  const foreign = await paired(there, await Browser.signIn(there));
  const path = `/approvals/${mine.question.approval_id}/approve`;
  expect(over(await foreign.ask("POST", path, yes(mine.question)))).toBe("ERR_NOT_OPEN");
  // Another person writes to the assistant and gets no word.
  const before = messenger.channel.arrived().length;
  const words = `approve ${mine.number} ${mine.question.short_code}`;
  const stranger = messenger.message(words, { sender_id: OTHER_ID, chat_id: OTHER_ID });
  messenger.channel.push(stranger);
  // The next message of the owner is answered, so the one before it has had its turn.
  await messenger.asks("/help");
  expect(messenger.repliesTo(stranger)).toEqual([]);
  expect(messenger.channel.arrived().length).toBe(before + 1);
  expect(await inKernel(mine)).toBe("no answer");
  // The owner takes both devices back a moment before the yes.
  const { owner, system } = messenger.shop.at;
  for (const { device_id } of (await system.call("trust.device_list", {})).devices)
    await owner.call("trust.device_revoke", { device_id });
  expect(await WAYS.phone(mine, mine)).toMatch(/^ERR_/u);
  await WAYS.messenger(mine, mine);
  expect(await inKernel(mine)).toBe("no answer");
  // The question was good all the time: the person at the computer answers it.
  expect(await WAYS.page(mine, mine)).toBe("approved");
});
