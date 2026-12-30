/**
 * A task from the phone (plan §13, function 1, R1). A text of the owner starts a real run of the CLI in a real git project, in an isolated
 * copy with a branch of its own. The answer says what came of it: the summary, the checks, a readable part of the diff, the branch and a
 * local reference for the review. Each case runs against the real kernel, the real channel and the real run, with a played model (the replay
 * of the runtime's test support). Nothing of ours is mocked. stands in: the fake channel is the messenger's server, which a test cannot reach.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SimClock } from "@harness/cron";
import { REPLY_PREFIX } from "@harness/gateways";
import { answerWithTask, startWhatsapp, type WhatsAppChannel } from "@harness/gateways/whatsapp";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { type FakeChannel, startFakeChannel } from "../../gateways/test/support/fake-channel.ts";
import { playedTransport } from "../../gateways/test/support/played-transport.ts";
import { setWhatsApp } from "../../gateways/test/whatsapp/support.ts";
import { says, text } from "../../runtime/test/support/replay.ts";
import { phoneTasks } from "../src/gateway/phone-task.ts";
import { projectId } from "../src/work/project.ts";
import { edits, Workshop, writes } from "./support/workshop.ts";

const ASSISTANT = "15555550199";
const OWNER_ID = "15555550100@s.whatsapp.net";
const RULES = {
  allowed_senders: ["+1 555 555 0100"],
  groups_enabled: false,
  allowed_groups: [] as string[],
  mention: "@assistant",
  max_replies_per_minute: 500,
};

let shop: Workshop;
let channel: FakeChannel;
let running: WhatsAppChannel | undefined;
let seq = 0;

beforeEach(async () => {
  shop = await Workshop.open();
  channel = await startFakeChannel();
  await setWhatsApp(shop.at.owner, true);
  seq = 0;
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  await channel.close();
  await shop.close();
});

/** What a test changes in the port of the phone: the channel closes, or an answer is refused once after its run has begun. */
interface StartOptions {
  readonly closing?: AbortSignal;
  /** The answers in the order they ended: `answered`, or `failed` with the message of the error. The answers are the real ones. */
  readonly ended?: string[];
  /** stands in: the kernel refuses the enqueue of the first answer once, after its run has begun; the test orders it, as no run can. */
  readonly refuseOnce?: boolean;
}

/** The channel for the projects that the phone may name. Each one is the project of the scene. */
async function start(
  projects: readonly string[],
  words: readonly string[] = [],
  over: StartOptions = {},
): Promise<void> {
  const real = answerWithTask(
    phoneTasks({
      io: { env: shop.env, interrupted: new AbortController().signal },
      system: shop.at.system,
      projects: async () =>
        projects.map(() => ({ project_id: projectId(shop.root), root: shop.root })),
      words,
      localOnly: false,
      closing: over.closing ?? new AbortController().signal,
    }),
  );
  let refused = false;
  // watches: each answer is recorded as it ends; the answer that comes out is the real one.
  const answer = async (request: Parameters<typeof real>[0]) => {
    try {
      const text = await real(request);
      if (over.refuseOnce === true && !refused) {
        refused = true;
        throw new Error("the enqueue is refused once");
      }
      over.ended?.push("answered");
      return text;
    } catch (error) {
      over.ended?.push(`failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };
  running = await startWhatsapp({
    kernel: shop.at.system,
    appHome: shop.at.home,
    env: { APP_GATEWAY_MODE: "mock" },
    clock: new SimClock("2026-12-25T07:00:00Z"),
    url: channel.url,
    transport: playedTransport(channel.url),
    account: ASSISTANT,
    ownerChat: OWNER_ID,
    rules: RULES,
    answer,
    projects: async () => projects.map((name) => ({ project_id: projectId(shop.root), name })),
    note: () => undefined,
    pauseMs: 20,
  });
}

function from(words: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  return {
    channel: "whatsapp",
    account: ASSISTANT,
    message_id: `WA-${seq}`,
    sender_id: OWNER_ID,
    chat_id: OWNER_ID,
    chat_kind: "private",
    kind: "text",
    text: words,
    received_at: "2026-12-25T07:00:00Z",
    ...over,
  };
}

/** Everything the channel has sent to the phone, in one text. */
const reply = (): string =>
  channel
    .arrived()
    .map((delivery) => delivery.text)
    .join("\n");

describe("a task from the phone", () => {
  it("a text starts a run in an isolated branch, and the answer tells the summary, the checks, the diff and the reference", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    await start(["harness"], ["--check", "test -f b.txt"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => reply()).toContain("Έγραψα το b.txt.");
    const branch = shop
      .git("branch", "--list", `${BRAND.command}/*`)
      .trim()
      .replace(/^[*+]\s*/u, "");
    expect(branch).toMatch(new RegExp(`^${BRAND.command}/\\S+$`, "u"));
    expect(reply()).toContain(say("task_checks", "el", { passed: "1", failed: "0", missing: "0" }));
    expect(reply()).toContain(
      say("task_branch", "el", { branch, files: "1", added: "1", removed: "0" }),
    );
    expect(reply()).toContain("+δύο");
    // The project itself is not changed: the work is in the copy, on its branch.
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    const copy = join(`${shop.root}-${BRAND.command}`, branch.slice(`${BRAND.command}/`.length));
    expect(existsSync(join(copy, "b.txt"))).toBe(true);
    // The reference of the answer is a command of this computer, and it shows the run.
    const [, run_id] = reply().match(new RegExp(`${BRAND.command} review (\\S+)`, "u")) ?? [];
    if (run_id === undefined) throw new Error("the answer has no reference to the run");
    expect((await shop.cli(["review", run_id])).exit).toBe(0);
  });

  it("each turn of its trace says that the owner has asked for it and through which channel, and so does inspect", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    await start(["harness"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => reply()).toContain("Έγραψα το b.txt.");
    const [run] = (await shop.at.system.call("run.list", {})).runs;
    const trace_id = run?.run_id ?? "";
    const written = () => shop.at.system.call("ledger.query_trace", { trace_id });
    const turnsIn = (spans: Awaited<ReturnType<typeof written>>) =>
      spans.filter(({ name }) => name === "harness.turn");
    // The last turn of a trace is written when the run has ended, with the count of what was lost, and the phone can have its answer before that.
    await expect.poll(async () => turnsIn(await written()).length).toBe(2);
    const spans = await written();
    const turns = turnsIn(spans);
    for (const { attributes } of turns)
      expect(attributes).toMatchObject({ origin_id: "user", surface: "whatsapp" });
    // The words of the message are in no span: the trace says how the run went and not what was asked.
    expect(JSON.stringify(spans)).not.toContain("Γράψε το b.txt");

    const said = await shop.cli(["inspect", trace_id, "--json"]);
    expect(said.json()).toMatchObject({ came_from: { origin_id: "user", surface: "whatsapp" } });
    expect((await shop.cli(["inspect", trace_id])).out).toContain("asked for by you, in WhatsApp");
    expect((await shop.cli(["explain", trace_id, "--json"])).json()).toMatchObject({
      came_from: { surface: "whatsapp" },
    });
  });

  it("an English request gets the answer in English, and a failing check is counted", async () => {
    await shop.scene([writes("b.txt", "two\n"), says(text("Written b.txt."))]);
    await start(["harness"], ["--check", "test -f missing.txt"]);
    channel.push(from("write b.txt"));
    await expect.poll(() => reply()).toContain("Written b.txt.");
    expect(reply()).toContain(say("task_checks", "en", { passed: "0", failed: "1", missing: "0" }));
    expect(reply()).toMatch(
      new RegExp(`Review it here, on this computer: ${BRAND.command} review \\S+`, "u"),
    );
    expect(reply().startsWith(REPLY_PREFIX)).toBe(true);
  });

  it("a task that changes no file gets its answer, and neither a branch without a change nor a check that no program could run", async () => {
    await shop.scene([says(text("Ένα αρχείο με λέξεις."))]);
    await start(["harness"]);
    channel.push(from("τι έχει εδώ μέσα;"));
    await expect.poll(() => reply()).toContain("Ένα αρχείο με λέξεις.");
    expect(reply()).toMatch(
      new RegExp(
        `^${REPLY_PREFIX}${say("task_done_same", "el")}\nΈνα αρχείο με λέξεις\\.\nΔες το εδώ, σε αυτόν τον υπολογιστή: ${BRAND.command} review \\S+$`,
        "u",
      ),
    );
  });

  it("a question is answered although the tests of the project were red before, and a change is not", async () => {
    const answer = says(text("Ένα μικρό project."));
    await shop.scene([answer, writes("b.txt", "δύο\n"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("Makefile"), "test:\n\tfalse\n");
    shop.git("add", "Makefile");
    shop.git("commit", "--quiet", "-m", "tests");
    await start(["harness"]);
    channel.push(from("Τι κάνει αυτό το project;"));
    await expect.poll(() => reply(), { timeout: 60_000 }).toContain("Ένα μικρό project.");
    const runs = async () => (await shop.at.system.call("run.list", { limit: 5 })).runs;
    const newest = async () => {
      const [{ run_id } = { run_id: "" }] = await runs();
      return shop.at.system.call("run.get", { run_id });
    };
    expect(await newest()).toMatchObject({
      state: "succeeded",
      contract: { acceptance_checks: [{ check_id: "tests", required: false }] },
    });
    channel.push(from("Γράψε το b.txt"));
    // Its test asks the owner first, with a card, so the run waits there.
    await expect.poll(async () => (await runs()).length, { timeout: 60_000 }).toBe(2);
    expect(await newest()).toMatchObject({
      contract: { acceptance_checks: [{ target: "make test", required: true }] },
    });
  });

  it("with two projects and no word about which one, the phone is asked, and no run starts", async () => {
    await shop.scene([says(text("unused"))]);
    await start(["harness", "other"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => channel.arrived().length).toBeGreaterThan(0);
    expect(reply()).not.toContain("Κλάδος");
    const found = (await shop.cli(["history", "--json"])).json() as { runs: unknown[] };
    expect(found.runs).toEqual([]);
  });
  it("a forwarded text begins no run: the chat asks in one sentence what should be done with it, in Greek and in English", async () => {
    await shop.scene([says(text("unused"))]);
    await start(["harness"]);
    channel.push(from("Γράψε το b.txt", { forwarded: true }));
    await expect.poll(() => reply()).toContain(say("task_forwarded", "el"));
    channel.push(from("write b.txt", { forwarded: true }));
    await expect.poll(() => reply()).toContain(say("task_forwarded", "en"));
    const { runs } = await shop.at.system.call("run.list", { limit: 10 });
    expect(runs).toHaveLength(0);
  });

  it("a second message in the same chat goes on with the same conversation, and its run knows the first", async () => {
    const model = await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    await start(["harness"], ["--check", "test -f b.txt"]);
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => reply()).toContain("Έγραψα το b.txt.");
    const [first] = (await shop.at.system.call("run.list", { limit: 10 })).runs;
    if (first === undefined) throw new Error("the first run is not there");
    const later = await shop.modelSays([says(text("Πρόσθεσα και δοκιμές."))]);
    channel.push(from("τώρα πρόσθεσε και δοκιμές"));
    await expect.poll(() => reply()).toContain("Πρόσθεσα και δοκιμές.");
    const runs = (await shop.at.system.call("run.list", { limit: 10 })).runs;
    expect(runs).toHaveLength(2);
    expect(runs.map((run) => run.session_id)).toEqual([first.session_id, first.session_id]);
    // The model of the second run was given the first message of the conversation.
    expect(JSON.stringify(later.player.requests)).toContain("Γράψε το b.txt");
    expect(model).toBeDefined();
  });

  it("a later message of the chat that changes a file tells that change: in the copy of the first one, and in a new copy when that one is gone", async () => {
    await shop.scene([
      ...[says(text("Ένα αρχείο.")), writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))],
      ...[writes("c.txt", "τρία\n", "c2"), says(text("Έγραψα και το c.txt."))],
    ]);
    await start(["harness"]);
    // Nothing is changed by the first task, so its copy goes when it has ended.
    channel.push(from("τι έχει εδώ μέσα;"));
    await expect.poll(() => reply()).toContain("Ένα αρχείο.");
    const said = async (words: string, end: string): Promise<string> => {
      const before = channel.arrived().length;
      channel.push(from(words));
      const now = () => channel.arrived().slice(before);
      await expect.poll(() => now().at(-1)?.text ?? "").toContain(end);
      return now().at(-1)?.text ?? "";
    };
    const second = await said("Γράψε το b.txt", "Έγραψα το b.txt.");
    expect(second).toContain("+δύο");
    const third = await said("Γράψε και το c.txt", "Έγραψα και το c.txt.");
    expect(third).toContain("+τρία");
    const branchIn = (words: string) => / (\S+\/[0-9a-f]+): /u.exec(words)?.[1];
    expect(branchIn(second)).toBeDefined();
    expect(branchIn(third)).toBe(branchIn(second));
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
  });

  it("a question after a change is told no change, and a task that goes on with a file is told only its own lines", async () => {
    await shop.scene([
      ...[writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))],
      ...[says(text("Έχει μία γραμμή."))],
      ...[edits("b.txt", "δύο\n", "δύο\nτρία\n", "c2"), says(text("Πρόσθεσα μία γραμμή."))],
    ]);
    await start(["harness"]);
    const said = async (words: string, end: string): Promise<string> => {
      const before = channel.arrived().length;
      channel.push(from(words));
      const now = () => channel.arrived().slice(before);
      await expect.poll(() => now().at(-1)?.text ?? "").toContain(end);
      return now().at(-1)?.text ?? "";
    };
    expect(await said("Γράψε το b.txt", "Έγραψα το b.txt.")).toContain("+δύο");
    const question = await said("τι έχει το b.txt;", "Έχει μία γραμμή.");
    expect(question).toContain(say("task_done_same", "el"));
    expect(question).not.toContain("b.txt:");
    expect(question).not.toContain("δύο");
    const third = await said("Πρόσθεσε μία γραμμή στο b.txt", "Πρόσθεσα μία γραμμή.");
    expect(third).toContain("+τρία");
    expect(third).not.toContain("+δύο");
    expect(third).toMatch(/αρχεία: 1, γραμμές: \+1 -0/u);
  });

  it("an answer that fails after its run has begun is asked again, and the run is found, not begun again", async () => {
    await shop.scene([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    const ended: string[] = [];
    await start(["harness"], ["--check", "test -f b.txt"], { refuseOnce: true, ended });
    channel.push(from("Γράψε το b.txt"));
    await expect.poll(() => reply()).toContain("Έγραψα το b.txt.");
    expect(ended).toEqual(["failed: the enqueue is refused once", "answered"]);
    expect(channel.arrived().filter((item) => item.text.includes("Έγραψα"))).toHaveLength(1);
    const { runs } = await shop.at.system.call("run.list", { limit: 10 });
    expect(runs).toHaveLength(1);
  });

  it("a link in the copy is never read: the word that it leads to is nowhere in the answer, and the link is named", async () => {
    // The secret is outside the copy, in the temporary place of the test, and it is there before the link is made.
    const secret = join(shop.at.home, "..", "secret-word.txt");
    writeFileSync(secret, "SECRET-WORD-7731\n");
    await shop.scene([says(text("Έκανα τη δουλειά.", 6_000))]);
    await start(["harness"]);
    channel.push(from("Φτιάξε ό,τι χρειάζεται"));
    const copies = `${shop.root}-${BRAND.command}`;
    await expect.poll(() => existsSync(copies) && readdirSync(copies).length > 0).toBe(true);
    expect(existsSync(secret)).toBe(true);
    symlinkSync(secret, join(copies, readdirSync(copies)[0] ?? "", "leak.txt"));
    await expect.poll(() => reply()).toContain("Έκανα τη δουλειά.");
    expect(reply()).not.toContain("SECRET-WORD-7731");
    expect(reply()).toContain("leak.txt");
  });

  it("a link to a pipe is never opened: the answer comes, and the link is named by its name only", async () => {
    // The pipe is outside the copy, in the temporary place of the test, and it is there before the link is made.
    const pipe = join(shop.at.home, "..", "pipe-outside");
    execFileSync("mkfifo", [pipe]);
    await shop.scene([says(text("Έκανα τη δουλειά.", 6_000))]);
    await start(["harness"]);
    channel.push(from("Φτιάξε ό,τι χρειάζεται"));
    const copies = `${shop.root}-${BRAND.command}`;
    await expect.poll(() => existsSync(copies) && readdirSync(copies).length > 0).toBe(true);
    expect(existsSync(pipe)).toBe(true);
    symlinkSync(pipe, join(copies, readdirSync(copies)[0] ?? "", "pipe-link.txt"));
    // A pipe that were opened for reading would hold the answer back for ever: the wait is bounded.
    await expect.poll(() => reply(), { timeout: 30_000 }).toContain("Έκανα τη δουλειά.");
    expect(reply()).toContain("pipe-link.txt");
    expect(reply()).toContain("not read");
  });

  it("closing the channel ends the following of a run, and the run goes on", async () => {
    await shop.scene([says(text("Έγραψα το b.txt.", 9_000))]);
    const closing = new AbortController();
    const ended: string[] = [];
    await start(["harness"], [], { closing: closing.signal, ended });
    channel.push(from("Γράψε το b.txt"));
    await expect
      .poll(async () => (await shop.at.system.call("run.list", { limit: 10 })).runs.length)
      .toBe(1);
    const [run] = (await shop.at.system.call("run.list", { limit: 10 })).runs;
    if (run === undefined) throw new Error("the run is not there");
    closing.abort();
    // The following ends at once with the reason, while the run still works.
    await expect.poll(() => ended.length, { timeout: 4_000 }).toBeGreaterThan(0);
    expect(ended[0]).toContain("stopped with the channel");
    expect((await shop.at.system.call("run.get", { run_id: run.run_id })).state).not.toBe(
      "succeeded",
    );
    await running?.close();
    running = undefined;
    // The run itself goes on to its end, without the channel.
    await expect
      .poll(async () => (await shop.at.system.call("run.get", { run_id: run.run_id })).state, {
        timeout: 60_000,
      })
      .toBe("succeeded");
  });
});
