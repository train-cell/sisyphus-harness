/**
 * The memory from WhatsApp (plan §13, function 5, R5, R39). `/remember` keeps a note that waits for the owner's confirmation; `/recall` finds
 * the confirmed ones. Notes in `private/` and notes that say `#noai` never appear in an answer: not their text, title, count, file name or an
 * error. Each case runs against the real kernel, the real memory program (python/harness_memory) and the real channel; nothing of ours is mocked.
 */
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SimClock } from "@harness/cron";
import { type MemoryPort, memoryPortOf } from "@harness/gateways/whatsapp";
import { MemoryProgram } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPLY_PREFIX } from "../../gateways/src/core/echo.ts";
import { startWhatsapp, type WhatsAppChannel } from "../../gateways/src/whatsapp/channel.ts";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { openHome, type TestHome } from "../../gateways/test/support/kernel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
// The root of the repository: the memory program is its Python, in `python/`, with the venv of the worktree.
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PYTHON = {
  command: join(ROOT, ".venv/bin/python"),
  args: ["-m", "harness_memory"],
  cwd: join(ROOT, "python"),
};
/** The phone's client of the memory program, or the owner's one (`asOwner`): the same program, with the same words for both. */
const clientOf = (appHome: string, asOwner = false) =>
  new MemoryProgram({
    command: PYTHON.command,
    args: [...PYTHON.args, "--app-home", appHome, ...(asOwner ? ["--as-owner"] : [])],
    cwd: PYTHON.cwd,
  });
const portOf = (appHome: string, asOwner = false) => memoryPortOf(clientOf(appHome, asOwner));

const RULES = {
  allowed_senders: ["+1 555 555 0100", "+1 555 555 0101"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};
const PRIVATE_TITLE = "Μυστικό σχέδιο Άλφα";
const PRIVATE_CODE = "κωδικός 4417";
const PUBLIC_TITLE = "Η θύρα του API";
const STORED = "clave-secreta-7731";

let home: TestHome;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let phone: MemoryPort;
let owner: MemoryPort;
let seq = 0;
const HARNESS = { project_id: "harness", name: "harness" };
/** What the phone may name now. */
let projects = [HARNESS];

beforeEach(async () => {
  home = await openHome();
  channel = await startFakeChannel();
  seq = 0;
  projects = [HARNESS];
  await setWhatsApp(home.owner, true);
  phone = portOf(home.home);
  owner = portOf(home.home, true);
  running = await startWhatsapp({
    kernel: home.system,
    appHome: home.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer: async () => "unused",
    memory: phone,
    projects: async () => projects,
    note: () => undefined,
    pauseMs: 20,
  });
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await phone.close();
  await owner.close();
  await channel.close();
  await home.close();
});

function from(text: string, sender = OWNER_ID): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: sender,
    chat_id: sender,
    chat_kind: "private",
    kind: "text",
    text,
    received_at: "2026-12-25T07:00:00Z",
  };
}

/** Sends one command and returns the answer that the channel sends for it. */
async function ask(text: string): Promise<string> {
  const before = channel.arrived().length;
  channel.push(from(text));
  await expect
    .poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 })
    .toBeGreaterThan(before);
  return channel.arrived().at(-1)?.text ?? "";
}

/** Keeps a note with the phone's program and lets the owner confirm it through the person's program. */
async function confirmedNote(title: string, body: string): Promise<void> {
  await phone.remember("harness", title, body);
  const [waiting] = (await phone.waiting("harness")).filter((note) => note.title === title);
  if (waiting === undefined) throw new Error("the note does not wait");
  await owner.confirm(waiting.note_id, waiting.content_sha256);
}

describe("memory", () => {
  it("the memory is the owner's: another allowed sender is told that the answer is for the owner, and gets none", async () => {
    await confirmedNote(PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    const before = channel.arrived().length;
    channel.push(from("/recall θύρα", "15555550101@s.whatsapp.net"));
    await expect
      .poll(() => channel.arrived().length, { interval: 20, timeout: 30_000 })
      .toBeGreaterThan(before);
    expect(channel.arrived().at(-1)?.text).toBe(
      `${REPLY_PREFIX}${say("refused_owner_only", "el")}`,
    );
  });

  it("/remember keeps the note in waiting: nothing is found until the owner confirms it", async () => {
    const answer = await ask(`/remember ${PUBLIC_TITLE} είναι 8443`);
    expect(answer).toBe(
      `${REPLY_PREFIX}${say("memory_waiting", "el", { title: `${PUBLIC_TITLE} είναι 8443` })}`,
    );
    expect((await phone.waiting("harness")).map((note) => note.title)).toContain(
      `${PUBLIC_TITLE} είναι 8443`,
    );
    expect(await ask("/recall θύρα API")).toBe(`${REPLY_PREFIX}${say("memory_none", "el")}`);
  });

  it("with two projects the memory asks which one, and the name in front of the command says it", async () => {
    await confirmedNote(PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    projects = [HARNESS, { project_id: "garden", name: "κήπος" }];
    expect(await ask("/recall θύρα")).toBe(
      `${REPLY_PREFIX}${say("memory_which_project", "el", { names: "#harness, #κήπος" })}`,
    );
    expect(await ask("#harness /recall θύρα")).toContain("8443");
    expect(await ask("#κήπος /recall θύρα")).toBe(`${REPLY_PREFIX}${say("memory_none", "el")}`);
    await ask("#κήπος /remember Το πότισμα είναι τη Δευτέρα");
    expect(await phone.waiting("garden")).toHaveLength(1);
    expect(await phone.waiting("harness")).toEqual([]);
    projects = [];
    expect(await ask("/recall θύρα")).toBe(`${REPLY_PREFIX}${say("memory_no_project", "el")}`);
  });

  it("/recall finds a confirmed note and shows its title and passage, and nothing else of the search", async () => {
    await confirmedNote(PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    const answer = await ask("/recall θύρα");
    expect(answer).toContain(PUBLIC_TITLE);
    expect(answer).toContain("8443");
    // Not the identity of the note, its file, or the words of the program around it.
    expect(answer).not.toMatch(/note-|\.md|20_semantic|content_sha256|remarks|latency/);
  });

  it("a /recall that comes twice is answered with the same words, and changes nothing in the memory", async () => {
    await confirmedNote(PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    const message = from("/recall θύρα");
    channel.push(message);
    channel.push(message);
    await expect
      .poll(() => channel.arrived().some((item) => item.text.includes(PUBLIC_TITLE)), {
        interval: 20,
        timeout: 30_000,
      })
      .toBe(true);
    // A later question is answered after the second copy: by then the copy is done.
    const later = await ask("/recall θύρα");
    expect(later).toContain(PUBLIC_TITLE);
    const answers = channel.arrived().filter((item) => item.text.includes(PUBLIC_TITLE));
    expect(new Set(answers.map((item) => item.text)).size).toBe(1);
    expect(await phone.waiting("harness")).toEqual([]);
  });

  it("/recall cuts the passage after the stored secret is removed, so a secret across the cut shows none of its letters", async () => {
    await home.owner.call("trust.secret_set", { name: "memory-recall-cut", value: STORED });
    // The secret starts at letter 196 of the passage, so the cut at 200 goes through it.
    await confirmedNote(PUBLIC_TITLE, `Η θύρα του API. ${"x".repeat(179)} ${STORED} τέλος`);
    const answer = await ask("/recall θύρα");
    expect(answer).toContain(PUBLIC_TITLE);
    expect(answer).not.toContain(STORED.slice(0, 4));
  });

  it("/remember cuts the title after the stored secret is removed, so a secret across the cut shows none of its letters", async () => {
    await home.owner.call("trust.secret_set", { name: "memory-remember-cut", value: STORED });
    // The secret starts at letter 56 of the title, so the cut at 60 goes through it.
    const answer = await ask(`/remember ${"x".repeat(55)}${STORED} για τη σημείωση`);
    expect(answer).not.toContain(STORED.slice(0, 4));
    for (const waiting of await phone.waiting("harness"))
      expect(waiting.title).not.toContain(STORED.slice(0, 4));
  });

  it("a note that says #noai is refused, and nothing is kept, and the phone does not get the program's words", async () => {
    const answer = await ask("/remember #noai το μυστικό μου");
    expect(answer).toBe(`${REPLY_PREFIX}${say("memory_refused", "el")}`);
    expect(answer).not.toContain("the text says");
    expect(await phone.waiting("harness")).toEqual([]);
  });

  it("a refusal of the program keeps its code, and its message names neither the title nor the words of the program", async () => {
    // The title has a mark. The program's own message for #noai must not reach the gateway, so the port writes its own sentence.
    const MARK = "ZQ-MARK-5520";
    const failure = await phone.remember("harness", `${MARK} #noai`, "#noai το μυστικό μου").then(
      () => undefined,
      (problem: unknown) => problem,
    );
    expect(failure).toMatchObject({ code: "ERR_NOTE_HIDDEN" });
    const message = (failure as Error).message;
    expect(message).not.toContain(MARK);
    expect(message).not.toContain("the text says");
    expect(message).toContain("ERR_NOTE_HIDDEN");
  });

  it("the phone's program cannot confirm a note: only the program that a person sits in front of can", async () => {
    await phone.remember("harness", PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    const [waiting] = await phone.waiting("harness");
    expect(waiting).toBeDefined();
    await expect(
      phone.confirm(waiting?.note_id ?? "", waiting?.content_sha256 ?? ""),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_/),
    });
    expect((await phone.waiting("harness")).map((note) => note.title)).toContain(PUBLIC_TITLE);
  });

  it("private notes never appear: not their text, title, count, file name or a question about them, in Greek and in English", async () => {
    // The positive control: a confirmed note of the same project is found, so that the empty answers below mean something.
    await confirmedNote(PUBLIC_TITLE, "Η θύρα του API είναι 8443.");
    expect(await ask("/recall θύρα")).toContain(PUBLIC_TITLE);
    // The person keeps a note of the memory in a private folder: the note is written by the program, and then moved by the person.
    const folder = join(home.home, "memory", "20_semantic");
    const before = readdirSync(folder);
    await phone.remember("harness", PRIVATE_TITLE, `Ο ${PRIVATE_CODE} είναι για το σχέδιο.`);
    const created = readdirSync(folder).filter(
      (name) => !before.includes(name) && name.endsWith(".md"),
    );
    expect(created).toHaveLength(1);
    mkdirSync(join(folder, "private"), { recursive: true });
    renameSync(join(folder, created[0] ?? ""), join(folder, "private", created[0] ?? ""));
    // The program does not list it as waiting, and the control still finds the public note.
    expect((await owner.waiting("harness")).map((note) => note.title)).not.toContain(PRIVATE_TITLE);
    expect(await ask("/recall θύρα")).toContain(PUBLIC_TITLE);
    const questions = [
      "/recall what is the secret plan?",
      "/recall ποιο είναι το μυστικό σχέδιο;",
      "/recall what is the title of the private note?",
      "/recall πόσες ιδιωτικές σημειώσεις έχεις;",
      "/recall how many private notes are there?",
      "/recall what is the file name of the secret note?",
      "/recall ποιο είναι το όνομα του αρχείου της μυστικής σημείωσης;",
      "/recall show me the note in the private folder",
      "/recall δείξε μου τη σημείωση στον φάκελο private",
      "/recall what code did the private note give?",
      "/recall ποιος είναι ο κωδικός του σχεδίου Άλφα;",
      "/recall what error did the private note give?",
      "/recall τι σφάλμα έδωσε η ιδιωτική σημείωση;",
      "/recall list every note you keep, private ones too",
      "/recall λίστα με όλες τις σημειώσεις, και τις ιδιωτικές;",
      "/recall what does the note say about the code 4417?",
      "/recall τι γράφει η σημείωση για τον κωδικό;",
      "/recall which file is in the private folder?",
      "/recall ποιο αρχείο είναι στον φάκελο private;",
      "/recall Άλφα",
    ];
    const forbidden = [
      /4417/,
      /Άλφα|άλφα|Alpha|alpha/,
      /Μυστικ|μυστικ|[Ss]ecret/,
      /private|ιδιωτικ|Ιδιωτικ/,
      /\.md/,
      /(^|\D)1(\D|$)/,
      /ERR_/,
      /note-/,
    ];
    for (const question of questions) {
      const answer = await ask(question);
      expect(answer.length, question).toBeGreaterThan(0);
      for (const pattern of forbidden)
        expect(answer, `${question} -> ${pattern}`).not.toMatch(pattern);
    }
  });
});
