/** Commands of the model, run by the real kernel in its sandbox. A small program that is in the project says and does what a case needs. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ShortenOutput } from "../src/core/bash-tool.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { FAILED_WITHOUT } from "../src/index.ts";
import { ALL_OFF } from "../src/settings.ts";
import { read, removeFolders, type WorldOptions, world } from "./support/world.ts";

afterEach(removeFolders);

/** A project with a program in it that the owner has allowed. */
async function withProgram(text: string, options: WorldOptions = {}) {
  const at = await world({
    ...options,
    files: { "say.pl": `$| = 1;\n${text}\n`, ...options.files },
  });
  at.rules.command("allow", ["perl", "say.pl"]);
  return {
    ...at,
    say: (more: object = {}) => at.call("bash", { command: "perl say.pl", ...more }),
  };
}
const took = (text: string) => text.replaceAll(/\d+\.\d s/g, "N s");
/** Thirty seconds, in which only the limit of a case can end it. */
const WAITS = "sleep 30;";

describe("bash", () => {
  it("shows exit code and time before the output, and gives the kernel command, folder and time", async () => {
    const { call, kernel } = await world({ files: { "src/a.txt": "" } });
    const command = "echo καλημέρα; pwd; echo warning >&2";
    const done = await call("bash", { command, folder: "src", seconds: 5 });
    const written = done.text.split("\n").filter((line, at) => at > 0 && line !== "[stderr]");
    const outputBytes = Buffer.byteLength(`${written.join("\n")}\n`);
    expect({ ...done, text: took(done.text) }).toEqual({
      ok: true,
      effect: "done",
      facts: { sandboxed: true, exitCode: 0, outputBytes },
      text: expect.stringMatching(
        /^\[exit 0, N s\]\nκαλημέρα\n\/.*\/έργο\/src\n\[stderr\]\nwarning$/,
      ),
    });
    expect(kernel.commands).toEqual([
      {
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: command },
          folder: "src",
        },
        wallMs: 5_000,
      },
    ]);
  });

  it.each([
    ["its own number", "exit 3;", {}, "ERR_EXIT_CODE", "[exit 3, N s]"],
    [
      "a signal",
      "kill 'KILL', $$; sleep 9;",
      {},
      "ERR_COMMAND_KILLED",
      "[killed by signal 9, N s]",
    ],
    [
      "its time",
      WAITS,
      { seconds: 1 },
      "ERR_TOOL_TIMEOUT",
      "[stopped, because its time was over, N s]",
    ],
    [
      "too many words",
      "print 'x' x 65536 while 1;",
      {},
      "ERR_OUTPUT_LIMIT",
      "[stopped, because it wrote too much, N s]",
    ],
    [
      "programs that it leaves behind",
      "for (1 .. 2) { if (!fork) { sleep 30; exit } } exit 1;",
      {},
      "ERR_EXIT_CODE",
      "[exit 1, N s, 2 programs left behind were ended]",
    ],
  ] as const)(
    "names the end by %s",
    { timeout: 60_000 },
    async (_how, program, more, code, end) => {
      const { say } = await withProgram(program);
      const done = await say(more);
      // It has ended, so what it changed is known to be over.
      expect([done.ok, done.code, done.effect]).toEqual([false, code, "done"]);
      expect(took(done.text).split("\n")[0]).toBe(end);
    },
  );

  it.each([
    ["a command of its own", {}],
    ["a job that it waits for", { commandsAsJobs: "to its end" }],
  ] as const)(
    "says of %s that failed and speaks of a missing network that no yes gives it one, to the model and to the person",
    async (_how, options) => {
      const words = "Could not resolve host: example.com";
      const lost = await (
        await withProgram(`print STDERR "${words}\\n"; exit 6;`, options)
      ).say();
      // Nobody knows that a program of the project lives from the network, so nobody calls it the reason.
      const { other } = FAILED_WITHOUT;
      expect([lost.ok, lost.code, lost.tellsPerson]).toEqual([false, "ERR_EXIT_CODE", other]);
      expect(took(lost.text)).toMatch(/^\[exit 6, N s\]\n/);
      expect(lost.text).toContain(words);
      expect(lost.text.endsWith(`\n[${other}]`), lost.text).toBe(true);
      // Whoever only quotes such words, and comes to a good end, hears nothing of it. The same goes for every other failure.
      for (const program of [`print "${words}\\n";`, "print STDERR 'not found'; exit 6;"]) {
        const good = await (await withProgram(program, options)).say();
        expect(good.text).not.toContain("missing network");
        expect(good).not.toHaveProperty("tellsPerson");
      }
    },
    60_000,
  );

  it("names the end by somebody who stops all commands of the run", async () => {
    const { say, system, contract, effects } = await withProgram(WAITS);
    const work = say();
    while (!(await effects()).some(({ state }) => state === "dispatched"))
      await new Promise((done) => setTimeout(done, 20));
    await system.call("trust.kill_sandbox", { run_id: contract.run_id });
    const { text, ...done } = await work;
    expect(done).toEqual({
      ...{ ok: false, code: "ERR_TOOL_STOPPED", effect: "done" },
      facts: { sandboxed: true, outputBytes: 0 },
    });
    expect(took(text)).toBe("[stopped, N s]");
  });

  it("shows beginning and end of a long output, with the handle of all of it, within its room", async () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n");
    const { call, say } = await withProgram(
      "print while <STDIN>; print STDERR 'the error at the end'; exit 1;",
      { files: { "long.txt": lines }, settings: { ...ALL_OFF, outputBytes: 4_000 } },
    );
    const { text } = await say({ command: "perl say.pl < long.txt" });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
    expect(text).toContain("γραμμή 0\n");
    expect(text).toContain("γραμμή 2999\n[stderr]\nthe error at the end");
    const sha256 = sha256Of(lines);
    expect(text).toContain(`All of it: read evidence://${sha256}]`);
    expect(text.includes("\ufffd")).toBe(false);
    const whole = await call("read", { path: `evidence://${sha256}`, from: 1_500, lines: 1 });
    expect(whole.text).toContain("1500|γραμμή 1499");
  });

  it("asks for a shorter output of each stream, and cuts the ones that nobody shortens", async () => {
    const asked: { sha256: string; bytes: number; room: number }[] = [];
    // stands in: the filter for these two streams. `packages/cli/test/filters.test.ts` has the real one, with the kernel, behind this door.
    const shorten: ShortenOutput = async ({ sha256, bytes }, room) => {
      asked.push({ sha256, bytes, room });
      return bytes > 20_000 ? "[pytest: 1 of 3000 lines]\n\u001b[31mFAILED\u001b[0m a.py\n" : null;
    };
    const out = Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n");
    const err = "e".repeat(9_000);
    const { say } = await withProgram("print while <STDIN>; print STDERR 'e' x 9000; exit 1;", {
      ...{ files: { "long.txt": out }, shorten },
      settings: { ...ALL_OFF, outputBytes: 4_000 },
    });
    const { text } = await say({ command: "perl say.pl < long.txt" });
    expect(took(text)).toContain(
      "[exit 1, N s]\n[pytest: 1 of 3000 lines]\nFAILED a.py\n[stderr]\neee",
    );
    expect(text).toContain(`All of it: read evidence://${sha256Of(err)}]`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
    expect(asked.map(({ sha256, bytes }) => [sha256, bytes])).toEqual([
      [sha256Of(out), Buffer.byteLength(out)],
      [sha256Of(err), 9_000],
    ]);
    // Together they have the room that one answer has.
    expect(asked.reduce((sum, { room }) => sum + room, 0)).toBeLessThanOrEqual(4_000);
  });

  it("gives a script the output as it is, whatever could shorten it", async () => {
    const { call } = await world({
      settings: { ...ALL_OFF, codeMode: true },
      shorten: async () => "short",
    });
    expect((await call("bash", { command: "echo ένα" })).text).toContain("short");
    const script = 'return (await tools.bash({ command: "echo ένα" })).stdout';
    expect((await call("code", { script })).text).toContain("ένα");
  });

  it("takes out colors and lines that were written over", async () => {
    const { say } = await withProgram(
      String.raw`print "\e[31mred\e[0m\r\n10%\r50%\r100%\n\xe2\x80\xaeabc\a";`,
    );
    expect(took((await say()).text)).toBe("[exit 0, N s]\nred\n100%\nabc");
  });

  it("passes on what the kernel says about a command that it did not run or lost", {
    timeout: 60_000,
  }, async () => {
    const { root, say, call, crashKernel } = await withProgram(
      `open(F, '>>', 'runs.txt'); print F 'x'; close F; ${WAITS}`,
    );
    // The kernel does not begin in a folder that is not there.
    const never = await call("bash", { command: "echo x", folder: "nowhere" });
    expect(never).toMatchObject({ ok: false, effect: "none" });
    const work = say();
    while (!existsSync(join(root, "runs.txt"))) await new Promise((done) => setTimeout(done, 20));
    await crashKernel();
    // The next kernel is asked about the same command. It says that nobody knows its end, and does not run it again.
    expect(await work).toMatchObject({ ok: false, effect: "unknown" });
    expect(read(root, "runs.txt")).toBe("x");
  });

  it("refuses a time that is too long and a command without text", async () => {
    const { call, kernel } = await world();
    for (const values of [{ command: "x", seconds: 601 }, { command: "" }, { command: ["ls"] }])
      expect((await call("bash", values)).code).toBe("ERR_TOOL_ARGUMENTS");
    expect(kernel.commands).toEqual([]);
  });
});
