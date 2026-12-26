import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryProgram } from "../../src/learning/skill-desk.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in-memory.ts", import.meta.url));
const programs: MemoryProgram[] = [];
const folders: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const program of programs.splice(0)) await program.close();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function program(answers: unknown[], options: { stopMs?: number; stubborn?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "desk-"));
  folders.push(folder);
  const file = join(folder, "answers.json");
  await writeFile(file, JSON.stringify(answers));
  if (options.stubborn === true) await writeFile(`${file}.stubborn`, "");
  const made = new MemoryProgram({
    command: process.execPath,
    args: [STAND_IN, file],
    ...(options.stopMs === undefined ? {} : { stopMs: options.stopMs }),
  });
  programs.push(made);
  return {
    desk: made,
    starts: async () => (await readFile(`${file}.starts`, "utf8")).split("\n").length - 1,
    /**
     * Until the program has written down its first question, however long the computer takes to start it. The file is there a moment before
     * its line, and a program that is killed in between leaves the next one to count from the beginning.
     */
    hasAsked: async () => {
      const asked = () =>
        existsSync(`${file}.asked`) ? readFileSync(`${file}.asked`, "utf8") : "";
      while (!asked().endsWith("\n")) await new Promise(setImmediate);
    },
  };
}

const opened = { source: "built-in", folder: "/skills/a", files: ["α.md"] };

describe("the memory program as a desk for skills", () => {
  it("is started once, and answers in the order of the questions", async () => {
    const { desk, starts } = await program([
      { ok: { skill: "skill.a" } },
      { ok: { skill: "" } },
      { ok: opened },
    ]);
    const both = await Promise.all([desk.choose("φτιάξε το", ""), desk.choose("hello", "")]);
    expect(both).toEqual(["skill.a", null]);
    expect(await desk.open("skill.a", "")).toEqual(opened);
    expect(await starts()).toBe(1);
  });

  it("gives the code of its refusal", async () => {
    const { desk } = await program([
      { error: { code: "ERR_NOT_FOUND", message: "there is no skill x" } },
      { error: { code: "strange" } },
    ]);
    await expect(desk.open("x", "")).rejects.toMatchObject({ code: "ERR_NOT_FOUND" });
    await expect(desk.open("x", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
  });

  it.each([
    ["broken", "broken"],
    ["another form", { ok: { skill: 7 } }],
    ["nothing", { ok: null }],
    ["the end", "end"],
  ])("%s is an error and no answer, and the next question works", async (_name, answer) => {
    const { desk } = await program([answer, { ok: { skill: "skill.a" } }]);
    await expect(desk.choose("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    expect(await desk.choose("a", "")).toBe("skill.a");
  });

  it("an opened skill in another form is an error", async () => {
    const { desk } = await program([
      { ok: { ...opened, source: "web" } },
      { ok: { source: "project" } },
    ]);
    await expect(desk.open("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    await expect(desk.open("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
  });

  it("a program that does not answer in time is ended, and the next question starts a new one", async () => {
    const { desk, starts, hasAsked } = await program(["silent", { ok: { skill: "skill.a" } }]);
    // Only the clock is another one. It stands still until the program has the question, so nobody has to be quick.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const isLate = expect(desk.choose("a", "")).rejects.toMatchObject({ code: "ERR_TIMEOUT" });
    await hasAsked();
    vi.advanceTimersByTime(60_000);
    await isLate;
    expect(await desk.choose("a", "")).toBe("skill.a");
    expect(await starts()).toBe(2);
  });

  it("an answer with more than 8 MiB is refused, the program is ended, and the next question starts a new one", async () => {
    const { desk, starts } = await program([
      { ok: { skill: "x".repeat(9 << 20) } },
      { ok: { skill: "skill.a" } },
    ]);
    await expect(desk.choose("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    expect(await desk.choose("a", "")).toBe("skill.a");
    expect(await starts()).toBe(2);
  }, 30_000);

  it("a line that never ends is refused while it still comes, and is not kept in memory", async () => {
    const { desk, starts } = await program(["flood", { ok: { skill: "skill.a" } }]);
    const before = process.memoryUsage().rss;
    await expect(desk.choose("a", "")).rejects.toThrow("answered with too much");
    expect(process.memoryUsage().rss - before).toBeLessThan(100 << 20);
    expect(await desk.choose("a", "")).toBe("skill.a");
    expect(await starts()).toBe(2);
  }, 30_000);

  it("close ends the program: the next question starts a new one", async () => {
    const { desk, starts } = await program([{ ok: { skill: "skill.a" } }, { ok: { skill: "b" } }]);
    expect(await desk.choose("a", "")).toBe("skill.a");
    await desk.close();
    expect(await desk.choose("a", "")).toBe("b");
    expect(await starts()).toBe(2);
  });

  it("a program that keeps running after its input is closed is killed when the stop time has passed", async () => {
    const { desk } = await program([{ ok: { skill: "skill.a" } }], { stopMs: 300, stubborn: true });
    expect(await desk.choose("a", "")).toBe("skill.a");
    const began = Date.now();
    await desk.close();
    expect(Date.now() - began).toBeLessThan(4_000);
  }, 30_000);

  it("a program that is not there is an error with a code", async () => {
    const missing = new MemoryProgram({ command: "/nowhere/python", args: [] });
    await expect(missing.choose("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    await missing.close();
  });
});
