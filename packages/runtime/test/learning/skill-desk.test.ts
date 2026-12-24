import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryProgram } from "../../src/learning/skill-desk.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in-memory.ts", import.meta.url));
const programs: MemoryProgram[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const program of programs.splice(0)) await program.close();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function program(answers: unknown[]) {
  const folder = await mkdtemp(join(tmpdir(), "desk-"));
  folders.push(folder);
  const file = join(folder, "answers.json");
  await writeFile(file, JSON.stringify(answers));
  const made = new MemoryProgram({ command: process.execPath, args: [STAND_IN, file] });
  programs.push(made);
  return {
    desk: made,
    starts: async () => (await readFile(`${file}.starts`, "utf8")).split("\n").length - 1,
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

  it("a program that is not there is an error with a code", async () => {
    const missing = new MemoryProgram({ command: "/nowhere/python", args: [] });
    await expect(missing.choose("a", "")).rejects.toMatchObject({ code: "ERR_MEMORY_PROGRAM" });
    await missing.close();
  });
});
