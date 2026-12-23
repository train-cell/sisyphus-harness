/** The keyboard of the person: only what is typed after a question answers it, and Ctrl-C stops the command also while it asks. */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Person } from "../src/ask.ts";
import type { Reply } from "./support/terminal.ts";
import { bash, Workshop } from "./support/workshop.ts";

const CTRL_C = "\u0003";
let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});

afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const typing = (...replies: Reply[]) => ({ isTerminal: true, replies });
const waiting = async () => (await shop.at.owner.call("trust.approval_list", {})).questions.length;
const lastRun = async () => (await shop.at.system.call("run.list", { limit: 1 })).runs[0];

/** A run that asks and is answered from another terminal. */
async function asks(): Promise<{ code: string; going: ReturnType<Workshop["cli"]> }> {
  await shop.scene([bash("touch x"), says(text("Εντάξει."))]);
  const going = shop.cli(["run", "Φτιάξε το x", "--wait-minutes", "5"]);
  return { code: await shop.questionCode(), going };
}

describe("words that were typed before the question", () => {
  it("allow nothing: the person had not seen what they would allow", async () => {
    const { code, going } = await asks();
    const early = await shop.cli(["approve", code], { isTerminal: true, input: "y\ny\n" });
    expect([early.exit, await waiting()]).toEqual([3, 1]);
    const no = await shop.cli(["approve", code, "--json"], typing(["Allow this once?", "n"]));
    expect([no.exit, no.json()]).toEqual([
      3,
      { error: { code: "ERR_INPUT_REQUIRED", message: expect.any(String), exit_code: 3 } },
    ]);
    await shop.cli(["deny", code]);
    await going;
  });

  it("are thrown away also when the computer is so busy that they come late", async () => {
    // A pipe of the system, as a keyboard is one: its bytes are there and nobody has read them.
    const typist = spawn("/bin/sh", ["-c", "echo y; read never"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const screen = new PassThrough();
    const person = new Person({
      stdin: typist.stdout,
      stdout: screen,
      stderr: screen,
      env: {},
      cwd: "/",
      interrupted: new AbortController().signal,
    });
    const asked = person.yesToThis("Allow this once?", AbortSignal.timeout(600));
    const until = performance.now() + 300;
    while (performance.now() < until);
    expect(await asked).toBeNull();
    person.close();
    typist.stdin.end();
  });
});

describe("Ctrl-C at a question", () => {
  it("cancels the run that asks, and leaves its receipt and no question", async () => {
    await shop.scene([bash("touch x"), says(text("Συνεχίζω."))]);
    const done = await shop.cli(["run", "Φτιάξε το x"], typing(["Allow this once?", CTRL_C]));
    expect(done.exit).toBe(130);
    expect(await lastRun()).toMatchObject({ state: "cancelled", state_reason: "user_cancelled" });
    expect(done.out).toContain("cancelled");
    expect([existsSync(shop.inProject("x")), await waiting()]).toEqual([false, 0]);
  });

  it("cancels a run that asks whether a server may start", async () => {
    await shop.scene([says(text("Συνεχίζω."))]);
    writeFileSync(
      shop.inProject(".mcp.json"),
      JSON.stringify({ mcpServers: { tools: { command: "node", args: ["server.mjs"] } } }),
    );
    const done = await shop.cli(["run", "Πες"], typing(["Allow this once?", CTRL_C]));
    expect(done.exit).toBe(130);
    expect(await lastRun()).toMatchObject({ state: "cancelled", state_reason: "user_cancelled" });
    expect(done.out).not.toContain("Συνεχίζω");
  });

  it("decides nothing about the question of another run", async () => {
    const { code, going } = await asks();
    const left = await shop.cli(
      ["approve", code, "--json"],
      typing(["Allow this once?", `${CTRL_C}y`]),
    );
    expect([left.exit, await waiting()]).toEqual([130, 1]);
    expect(left.json()).toMatchObject({ error: { code: "ERR_INTERRUPTED", exit_code: 130 } });
    await shop.cli(["deny", code]);
    await going;
  });

  it("stores no key", async () => {
    const left = await shop.cli(["key", "set", "cloud"], typing(["Key for cloud", CTRL_C]));
    expect(left.exit).toBe(130);
    expect((await shop.cli(["key", "status", "cloud"])).out).toContain("not stored");
  });
});

describe("the items of the home folder", () => {
  const top = mkdtempSync(join(tmpdir(), "keyboard-"));
  const env = { HOME: join(top, "home"), APP_HOME: join(top, "app") };
  beforeAll(() => {
    for (const name of [".claude/CLAUDE.md", ".codex/AGENTS.md"]) {
      mkdirSync(join(env.HOME, name, ".."), { recursive: true });
      writeFileSync(join(env.HOME, name), `Απάντα στα ελληνικά: ${name}\n`);
    }
  });
  afterAll(() => rmSync(top, { recursive: true, force: true }));
  const copied = () => (existsSync(env.APP_HOME) ? execFileSync("find", [env.APP_HOME]) : "");

  it("are shown where the question is, so nobody says yes to something that went into a file", async () => {
    const no = await shop.cli(["import", "home"], {
      env,
      ...typing(["Copy this one?", "n"], ["Copy this one?", "n"]),
    });
    expect(no.err).toMatch(/2 of 2[\s\S]*Απάντα στα ελληνικά[\s\S]*Copy this one\?/);
    expect(no.out).toBe("Nothing was copied.\n");
  });

  it("are not copied for words that came before, and none is when the person leaves at the last one", async () => {
    const early = await shop.cli(["import", "home"], {
      env,
      isTerminal: true,
      input: "y\ny\n",
    });
    expect([early.out, copied()]).toEqual(["Nothing was copied.\n", ""]);
    const left = await shop.cli(["import", "home"], {
      env,
      ...typing(["Copy this one?", "y"], ["Copy this one?", CTRL_C]),
    });
    expect([left.exit, copied()]).toEqual([130, ""]);
  });
});
