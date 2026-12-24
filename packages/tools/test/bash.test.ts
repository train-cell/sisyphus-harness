import { afterEach, describe, expect, it } from "vitest";
import type { ShortenOutput } from "../src/core/bash-tool.ts";
import { ToolError } from "../src/errors.ts";
import { ALL_OFF } from "../src/settings.ts";
import { removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

describe("bash", () => {
  it("shows exit code and time before the output, and gives the kernel command, folder and time", async () => {
    const { call, kernel } = await world();
    kernel.onCommand = async () => kernel.end({ out: "καλημέρα\n", err: "warning\n" });
    const values = { command: "echo καλημέρα", folder: "src", seconds: 5 };
    expect(await call("bash", values)).toEqual({
      ok: true,
      effect: "done",
      text: "[exit 0, 1.2 s]\nκαλημέρα\n[stderr]\nwarning",
    });
    expect(kernel.commands).toEqual([
      {
        request: {
          permission: "process_exec",
          tool_class: "shell",
          command: { shell: "echo καλημέρα" },
          folder: "src",
        },
        wallMs: 5_000,
      },
    ]);
  });

  it.each([
    [{ code: 3 }, "ERR_EXIT_CODE", "[exit 3, 1.2 s]"],
    [{ end: "signal", code: 9 }, "ERR_COMMAND_KILLED", "[killed by signal 9, 1.2 s]"],
    [
      { end: "deadline", code: null },
      "ERR_TOOL_TIMEOUT",
      "[stopped, because its time was over, 1.2 s]",
    ],
    [
      { end: "output_limit", code: null },
      "ERR_OUTPUT_LIMIT",
      "[stopped, because it wrote too much, 1.2 s]",
    ],
    [{ end: "stopped", code: null }, "ERR_TOOL_STOPPED", "[stopped, 1.2 s]"],
    [
      { code: 1, left_behind: 2 },
      "ERR_EXIT_CODE",
      "[exit 1, 1.2 s, 2 programs left behind were ended]",
    ],
  ] as const)("names the end %o", async (end, code, text) => {
    const { call, kernel } = await world();
    kernel.onCommand = async () => kernel.end(end);
    // It has ended, so what it changed is known to be over.
    expect(await call("bash", { command: "x" })).toEqual({ ok: false, code, text, effect: "done" });
  });

  it("shows beginning and end of a long output, with the handle of all of it, within its room", async () => {
    const { call, kernel } = await world({ settings: { ...ALL_OFF, outputBytes: 4_000 } });
    const lines = Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n");
    kernel.onCommand = async () => kernel.end({ out: lines, err: "the error at the end", code: 1 });
    const { text } = await call("bash", { command: "x" });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
    expect(text).toContain("γραμμή 0\n");
    expect(text).toContain("γραμμή 2999\n[stderr]\nthe error at the end");
    const { sha256 } = kernel.keep(lines);
    expect(text).toContain(`All of it: read evidence://${sha256}]`);
    expect(text.includes("\ufffd")).toBe(false);
    const whole = await call("read", { path: `evidence://${sha256}`, from: 1_500, lines: 1 });
    expect(whole.text).toContain("1500|γραμμή 1499");
  });

  it("asks for a shorter output of each stream, and cuts the ones that nobody shortens", async () => {
    const asked: { sha256: string; bytes: number; room: number }[] = [];
    const shorten: ShortenOutput = async ({ sha256, bytes }, room) => {
      asked.push({ sha256, bytes, room });
      return bytes > 20_000 ? "[pytest: 1 of 3000 lines]\n\u001b[31mFAILED\u001b[0m a.py\n" : null;
    };
    const { call, kernel } = await world({
      settings: { ...ALL_OFF, outputBytes: 4_000 },
      shorten,
    });
    const out = Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n");
    const err = "e".repeat(9_000);
    kernel.onCommand = async () => kernel.end({ out, err, code: 1 });
    const { text } = await call("bash", { command: "pytest" });
    expect(text).toContain(
      "[exit 1, 1.2 s]\n[pytest: 1 of 3000 lines]\nFAILED a.py\n[stderr]\neee",
    );
    expect(text).toContain(`All of it: read evidence://${kernel.keep(err).sha256}]`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
    expect(asked.map(({ sha256, bytes }) => [sha256, bytes])).toEqual([
      [kernel.keep(out).sha256, Buffer.byteLength(out)],
      [kernel.keep(err).sha256, 9_000],
    ]);
    // Together they have the room that one answer has.
    expect(asked.reduce((sum, { room }) => sum + room, 0)).toBeLessThanOrEqual(4_000);
  });

  it("gives a script the output as it is, whatever could shorten it", async () => {
    const { call, kernel } = await world({
      settings: { ...ALL_OFF, codeMode: true },
      shorten: async () => "short",
    });
    kernel.onCommand = async () => kernel.end({ out: "ένα\n" });
    expect((await call("bash", { command: "x" })).text).toContain("short");
    const script = 'return (await tools.bash({ command: "x" })).stdout';
    expect((await call("code", { script })).text).toContain("ένα");
  });

  it("takes out colors and lines that were written over", async () => {
    const { call, kernel } = await world();
    kernel.onCommand = async () =>
      kernel.end({ out: "\u001b[31mred\u001b[0m\r\n10%\r50%\r100%\n\u202eabc\u0007" });
    expect((await call("bash", { command: "x" })).text).toBe("[exit 0, 1.2 s]\nred\n100%\nabc");
  });

  it("passes on what the kernel says about a command that it did not run or lost", async () => {
    const { call, kernel } = await world();
    for (const effect of ["none", "unknown"] as const) {
      kernel.onCommand = async () => {
        throw new ToolError("ERR_SANDBOX_TEARDOWN", "it is not certain", effect);
      };
      expect(await call("bash", { command: "x" })).toMatchObject({
        ok: false,
        code: "ERR_SANDBOX_TEARDOWN",
        effect,
      });
    }
  });

  it("refuses a time that is too long and a command without text", async () => {
    const { call, kernel } = await world();
    for (const values of [{ command: "x", seconds: 601 }, { command: "" }, { command: ["ls"] }])
      expect((await call("bash", values)).code).toBe("ERR_TOOL_ARGUMENTS");
    expect(kernel.commands).toEqual([]);
  });
});
