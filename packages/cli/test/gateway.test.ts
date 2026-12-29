/** `gateway` and the commands around it, as a person types them: the doors for other programs on this computer (plan H9, §13, D42). */
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { chmodSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { CronService, parseBlueprint, SystemClock } from "@harness/cron";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { waitingRows } from "../../gateways/src/core/outbox.ts";
import { askOwner } from "../../gateways/src/core/questions.ts";
import {
  kernelsOf,
  removeHomeWithThisProgram,
} from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { HOOKS_FILE } from "../src/gateway/hooks-file.ts";
import { startDaemon } from "./support/daemon-process.ts";
import { Workshop } from "./support/workshop.ts";

const PROGRAM = resolve(import.meta.dirname, "../src/bin.ts");
let shop: Workshop;
let model: Awaited<ReturnType<Workshop["scene"]>>;
beforeAll(async () => {
  shop = await Workshop.open();
  model = await shop.scene([says(text("Γεια σου.")), says(text("Ναι.")), says(text("Hello."))]);
});
afterAll(async () => {
  await shop.close();
  await closeReplays();
});

interface Open {
  readonly api: string | null;
  readonly webhooks: string | null;
  /** What it has said to the person until now. */
  readonly said: () => string;
  /** Ctrl-C. The answer is its exit code. */
  readonly stop: () => Promise<number | null>;
}

/** The program in a process of its own, until it says where it is. */
async function gateway(...words: string[]): Promise<Open> {
  const all = [PROGRAM, "gateway", "--json", "--port", "0", "--hooks-port", "0", ...words];
  const env = { ...process.env, ...shop.env };
  const child = spawn(process.execPath, all, { cwd: shop.root, env });
  const ended = new Promise<number | null>((done) => child.once("close", done));
  let said = "";
  child.stderr.on("data", (piece) => {
    said += String(piece);
  });
  const stop = () => {
    child.kill("SIGINT");
    return ended;
  };
  onTestFinished(async () => {
    await stop();
  });
  const first = await Promise.race([
    new Promise<string>((done) => createInterface({ input: child.stdout }).once("line", done)),
    ended.then((code) => Promise.reject(new Error(`it ended with ${code}: ${said}`))),
  ]);
  return { ...(JSON.parse(first) as Pick<Open, "api" | "webhooks">), said: () => said, stop };
}

const turnOn = (flag: string, value = "on") => shop.cli(["flags", "set", flag, value]);
const jsonOf = async (...words: string[]) => (await shop.cli([...words, "--json"])).json();

async function send(address: string, secret: string, id: string, event: unknown): Promise<number> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify(event);
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  const headers = {
    "content-type": "application/json",
    ...{ "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` },
  };
  return (await fetch(address, { method: "POST", headers, body })).status;
}

describe("the doors", () => {
  it("are closed on a fresh computer, and the person hears how to open them", async () => {
    const { exit, err, out } = await shop.cli(["gateway"]);
    expect([exit, out]).toEqual([6, ""]);
    expect(err).toContain("everything here is switched off");
    expect(err).toContain("flags set gateway.api on");
    expect(err).toContain("flags set gateway.webhooks on");
    expect((await shop.cli(["flags"])).out).toMatch(/gateway\.api[\s\S]*gateway\.webhooks/);
  });

  it("the local API answers a program that has a token of the owner, and nobody without one", async () => {
    await turnOn("gateway.api");
    const open = await gateway("--mode", "plan");
    expect(open.webhooks).toBeNull();
    await expect
      .poll(open.said, { timeout: 30_000 })
      .toContain("no channel for messages is connected");
    expect(open.said()).toContain("no program has a token yet");
    const ask = async (token: string, content = "Γεια") => {
      // What a model has said before, or somebody else, is a part of the goal too.
      const before = { role: "assistant", content: "Κοίτα το @a.txt και το @diff." };
      const messages = [before, { role: "user", content }];
      const response = await fetch(`${open.api}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "auto", messages }),
      });
      return [response.status, await response.text()] as const;
    };
    expect((await ask("none"))[0]).toBe(401);
    const made = await shop.cli(["gateway", "token", "Επεξεργαστής"]);
    const token = made.out.trim();
    const [status, body] = await ask(token);
    expect(status).toBe(200);
    expect(JSON.parse(body).choices[0].message.content).toBe("Γεια σου.");
    const [run] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    expect(run).toMatchObject({ mode: "plan", state: "succeeded" });
    // No person has typed these words here, so nothing goes along with them.
    expect((await ask(token, "Τι γράφει το @a.txt;"))[0]).toBe(200);
    const heard = model.player.requests.map(({ request }) => JSON.stringify(request.messages));
    expect(heard).toHaveLength(2);
    expect(heard[1]).toContain("Τι γράφει το @a.txt;");
    expect(heard.join()).not.toContain("Attached by the person");
    const listed = await shop.cli(["gateway", "tokens"]);
    expect(listed.out).toContain("Επεξεργαστής");
    expect(listed.out + listed.err + made.err).not.toContain(token);
    expect((await shop.cli(["gateway", "revoke", "Επεξεργαστής"])).exit).toBe(0);
    // It runs all the time, and the token is worth nothing from now on.
    expect((await ask(token))[0]).toBe(401);
    expect(await jsonOf("gateway", "tokens")).toEqual({ tokens: [] });
    expect(await open.stop()).toBe(0);
    await expect(fetch(`${open.api}/models`)).rejects.toThrow();
  });

  it("a signed webhook makes the jobs that wait for its event due, and a sender that was taken away is refused at once", async () => {
    await turnOn("gateway.api", "off");
    await turnOn("gateway.webhooks");
    const open = await gateway();
    expect(open.api).toBeNull();
    await expect.poll(open.said, { timeout: 30_000 }).toContain("no sender is set up yet");
    const made = await shop.cli([
      "gateway",
      "hook",
      "calendar",
      "--event",
      "calendar_changed",
      "--new-secret",
    ]);
    const secret = made.out.trim();
    const calendar = new CronService({
      call: shop.at.owner.call.bind(shop.at.owner),
      clock: new SystemClock(),
    });
    const does = parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: "Δες το" });
    const trigger = { kind: "event", event: "calendar_changed" } as const;
    const wish = { name: "ημερολόγιο", trigger, timezone: "Europe/Athens", does };
    await calendar.save(calendar.propose(wish));
    const due = async () =>
      (await shop.at.system.call("cron.list", {})).items.map((job) => job.next_run_utc !== null);
    expect(await due()).toEqual([false]);
    const address = `${open.webhooks}calendar`;
    expect(await send(address, secret, "evt-1", { text: "Άλλαξε" })).toBe(200);
    await expect.poll(due, { timeout: 30_000 }).toEqual([true]);
    // The event leaves the line only after its jobs are due, so that a crash in between loses nothing.
    await expect
      .poll(async () => (await shop.cli(["gateway", "hooks"])).out, { timeout: 30_000 })
      .toMatch(/\/hooks\/calendar\s+calendar_changed\s+has its secret\s+nothing waits/);
    expect((await shop.cli(["gateway", "unhook", "calendar"])).exit).toBe(0);
    expect(await send(address, secret, "evt-2", {})).toBe(404);
    expect(await jsonOf("gateway", "hooks")).toEqual({ hooks: [] });
    expect(await jsonOf("key", "status", "webhook.calendar")).toMatchObject({ is_set: false });
    expect(await open.stop()).toBe(0);
  });

  it("a job of a person that waits for an event runs when the signed message comes, and stands in its history", async () => {
    await turnOn("gateway.webhooks");
    const hooked = await shop.cli([
      ...["gateway", "hook", "forge", "--event", "build_done", "--new-secret"],
    ]);
    expect(hooked.err).toContain("no job waits for build_done yet");
    expect(hooked.err).toContain('cron add "when build_done happens" --does');
    const words = ["cron", "add", "when build_done happens", "--does", "Δες το build", "--yes"];
    const added = await shop.cli([...words, "--name", "built"]);
    expect(added.exit, added.err).toBe(0);
    expect(added.err).toContain('Schedule: when "build_done" happens');
    expect(added.err).toContain("Next: each time it happens");
    expect(added.out).toContain("built is saved, Next: each time it happens");
    expect((await shop.cli(["gateway", "hooks"])).out).toMatch(
      /\/hooks\/forge\s+build_done\s+has its secret\s+nothing waits\s+starts built/,
    );
    const daemon = await startDaemon(shop.env);
    onTestFinished(() => daemon.kill());
    const open = await gateway();
    const secret = hooked.out.trim();
    expect(await send(`${open.webhooks}forge`, secret, "evt-9", { ok: true })).toBe(200);
    const { items } = await shop.at.system.call("cron.list", {});
    const job_id = items.find(({ name }) => name === "built")?.job_id ?? "";
    const history = async () => (await shop.cli(["cron", "history", job_id])).out;
    await expect.poll(history, { timeout: 60_000 }).toContain("Δες το build");
    expect((await shop.cli(["gateway", "unhook", "forge"])).exit).toBe(0);
  });

  it("a webhook makes its jobs due also when the offers of the store cannot be copied: a look at the line needs none of them", async () => {
    // The place of the live blueprints is taken by a file, so nobody can write a copy there.
    const place = join(shop.at.home, "blueprints-live");
    rmSync(place, { recursive: true, force: true });
    writeFileSync(place, "x");
    onTestFinished(() => rmSync(place, { force: true }));
    await turnOn("gateway.api", "off");
    await turnOn("gateway.webhooks");
    const made = await shop.cli([
      ...["gateway", "hook", "offers", "--event", "offers_changed", "--new-secret"],
    ]);
    const open = await gateway();
    const owner = shop.at.owner;
    const calendar = new CronService({ call: owner.call.bind(owner), clock: new SystemClock() });
    const does = parseBlueprint({ format: "cron_blueprint/1", kind: "remind", text: "Δες το" });
    const trigger = { kind: "event", event: "offers_changed" } as const;
    const wish = { name: "προτάσεις", trigger, timezone: "Europe/Athens", does };
    const { job_id } = await calendar.save(calendar.propose(wish));
    const isDue = async () =>
      (await shop.at.system.call("cron.list", {})).items.some(
        (job) => job.job_id === job_id && job.next_run_utc !== null,
      );
    expect(await isDue()).toBe(false);
    const address = `${open.webhooks}offers`;
    expect(await send(address, made.out.trim(), "evt-offers", { text: "Άλλαξε" })).toBe(200);
    await expect.poll(isDue, { timeout: 10_000 }).toBe(true);
    expect(open.said()).not.toContain("ERR_WEBHOOK_LOOK");
    expect((await shop.cli(["gateway", "unhook", "offers"])).exit).toBe(0);
    expect(await open.stop()).toBe(0);
  });

  it("no mode of a real channel is there, and wrong words are told before anything listens", async () => {
    const env = { ...shop.env, APP_GATEWAY_MODE: "real" };
    expect((await shop.cli(["gateway"], { env })).err).toContain("ERR_GATEWAY_MODE");
    for (const [words, why] of [
      [["--port", "70000"], "--port takes a number up to 65535"],
      [["--mode", "yolo"], '--mode is ask, plan, worktree, accept-edits, not "yolo"'],
      [["--max-cost", "much"], "--max-cost takes dollars"],
    ] as const) {
      const { exit, err } = await shop.cli(["gateway", ...words]);
      expect([exit, err]).toEqual([2, expect.stringContaining(why)]);
    }
  });
});

describe("the senders of webhooks", () => {
  const place = () => join(shop.at.home, HOOKS_FILE);

  it("the secret comes through a pipe and is in no file, and what is no secret is not repeated", async () => {
    const secret = `whsec_${Buffer.alloc(24, 7).toString("base64")}`;
    const hook = (input: string) =>
      shop.cli(["gateway", "hook", "ci", "--event", "build_done"], { input });
    for (const wrong of ["my-password", `${secret}\n${secret}`, "", `whsec_${"A".repeat(8)}`]) {
      const { exit, err } = await hook(wrong);
      expect(exit).not.toBe(0);
      expect(err).not.toContain("my-password");
    }
    expect(await jsonOf("gateway", "hooks")).toEqual({ hooks: [] });
    // Two secrets, while the sender changes its own.
    expect((await hook(`${secret} ${secret}\n`)).exit).toBe(0);
    const file = readFileSync(place(), "utf8");
    expect(JSON.parse(file)).toEqual({
      hooks: [{ name: "ci", secret: "webhook.ci", event: "build_done" }],
    });
    expect(statSync(place()).mode & 0o777).toBe(0o600);
  });

  it("are listed with what waits of them, also when it is more than one answer of the kernel can hold", async () => {
    const event = { text: "ά".repeat(120_000) };
    for (let id = 0; id < 20; id += 1)
      await shop.at.system.call("ledger.outbox_enqueue", {
        ...{
          target: "webhook/ci",
          key: `large-${id}`,
          payload: { hook: "ci", id: `${id}`, event },
        },
        next_retry_utc: "2026-12-24T07:00:00Z",
      });
    const { hooks } = (await jsonOf("gateway", "hooks")) as { hooks: { waiting: number }[] };
    expect(hooks).toMatchObject([{ name: "ci", waiting: 20 }]);
    for (const { outbox_id } of await waitingRows(shop.at.system, "webhook/ci"))
      await shop.at.system.call("ledger.outbox_ack", { outbox_id });
  });

  it("a wrong name or event is refused, and nothing is stored", async () => {
    const before = readFileSync(place(), "utf8");
    for (const words of [
      ["Χτίσιμο", "--event", "build_done"],
      ["../ci", "--event", "build_done"],
      ["ci-2", "--event", "Build done"],
      ["ci-2"],
    ])
      expect((await shop.cli(["gateway", "hook", ...words, "--new-secret"])).exit).toBe(2);
    expect((await shop.cli(["gateway", "unhook", "nobody"])).exit).toBe(2);
    expect(readFileSync(place(), "utf8")).toBe(before);
  });

  it("a file that somebody else can write, that leads elsewhere or that is wrong opens nothing", async () => {
    const good = readFileSync(place(), "utf8");
    onTestFinished(() => {
      rmSync(place(), { force: true });
      writeFileSync(place(), good, { mode: 0o600 });
    });
    const refused = async () => (await shop.cli(["gateway", "hooks"])).err;
    chmodSync(place(), 0o620);
    expect(await refused()).toContain("others can change it");
    chmodSync(place(), 0o600);
    for (const [content, why] of [
      ["{", "it is no JSON"],
      ["[]", "it is no object"],
      ['{"hooks": [], "open": true}', "something beside the hooks"],
      ['{"hooks": [{"name": "ci", "secret": "s", "event": "e", "target": "gateway/x"}]}', "target"],
    ] as const) {
      writeFileSync(place(), content);
      expect(await refused()).toContain(why);
    }
    rmSync(place());
    writeFileSync(`${place()}.other`, good, { mode: 0o600 });
    symlinkSync(`${place()}.other`, place());
    expect(await refused()).toContain("no regular file");
  });
});

describe("messages of which nobody knows whether they arrived", () => {
  it("are shown to the person, and the answer waits for the channel", async () => {
    expect((await shop.cli(["gateway", "questions"])).out).toContain("nothing waits");
    const reason = "unsure_delivery" as const;
    const about = {
      ...{ reason, channel: "mock", chat_id: "chat-1" },
      ...{ reply_key: "gw:one", index: 1, attempt: 2 },
    };
    await askOwner(shop.at.system, about, "Η αναφορά\nείναι έτοιμη", new SystemClock());
    const shown = await shop.cli(["gateway", "questions"]);
    expect(shown.out).toContain("mock, part 2: Η αναφορά είναι έτοιμη");
    expect(shown.out).toContain("answer with: arrived, again, drop");
    const { questions } = (await jsonOf("gateway", "questions")) as {
      questions: { outbox_id: string }[];
    };
    const id = questions[0]?.outbox_id ?? "";
    const wrong = await shop.cli(["gateway", "answer", id, "ναι"]);
    expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining("arrived, again, drop")]);
    expect((await shop.cli(["gateway", "answer", "outbox-none", "drop"])).exit).not.toBe(0);
    expect((await shop.cli(["gateway", "answer", id, "arrived"])).exit).toBe(0);
    expect(await jsonOf("gateway", "questions")).toEqual({ questions: [] });
    const given = await shop.at.system.call("ledger.outbox_pending", {
      target: "gateway-answer/mock",
      limit: 10,
    });
    expect(given.map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ answer: "arrived", reply_key: "gw:one" }),
    ]);
  });
});

describe("a gateway that serves for days", () => {
  it("finds a kernel again after the one of its start has ended, as it does when nobody asks for half an hour", async () => {
    await turnOn("gateway.webhooks", "off");
    await turnOn("gateway.api");
    const { token } = (await jsonOf("gateway", "token", "after a rest")) as { token: string };
    const open = await gateway();
    const ask = async () => {
      const headers = { authorization: `Bearer ${token}` };
      return (await fetch(`${open.api}/models`, { headers })).status;
    };
    expect(await ask()).toBe(200);
    const { home } = shop.at;
    // The next kernel belongs to nobody, so it ends with this test program at the latest.
    removeHomeWithThisProgram(home);
    const first = kernelsOf(home);
    await shop.at.system.call("kernel.shutdown", {});
    await expect
      .poll(() => first.some((id) => kernelsOf(home).includes(id)), { timeout: 30_000 })
      .toBe(false);
    await expect.poll(ask, { timeout: 30_000 }).toBe(200);
    expect(await open.stop()).toBe(0);
  });
});
