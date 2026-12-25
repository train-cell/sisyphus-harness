/**
 * The rules around the real recorder: off by default, visible, stopped by one key, and only with the permission of the owner
 * (plan §9.2). No test starts the program that looks at the screen. A stand-in says the lines of a file in its place.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RecordedEvent } from "../../src/record/events.ts";
import { recordFlagRows } from "../../src/record/flags.ts";
import { macRecorder, SCREEN_PROGRAM } from "../../src/record/mac-recorder.ts";
import { ProgramRecorder, type Start, startProgram } from "../../src/record/program-recorder.ts";
import type { RecordingOrder } from "../../src/record/recorder.ts";
import type { Script } from "./stand-in/recorder.ts";
import { click, END, events, inApp } from "./support.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in/recorder.ts", import.meta.url));
const ORDER: RecordingOrder = { title: "Δοκιμή", language: "el", inputs: ["Πελάτης"] };
const READY = { type: "ready", stop_key: "escape" };
const never = new AbortController().signal;

let folder: string;
let children: ChildProcess[];
const rows = (value: boolean, model_id = "*") =>
  recordFlagRows("2026-03-02T10:00:00.000Z").map((row) => ({
    ...row,
    model_id,
    value: { kind: "switch", value } as const,
  }));
const ON = rows(true);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "stand-in-"));
  children = [];
});
afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(folder, { recursive: true, force: true });
});

// stands in: the program that sees the screen of a person. It is a real program with the same lines.
function standIn(script: Script, patience = { readyMs: 20_000, leaveMs: 200 }): ProgramRecorder {
  const file = join(folder, "script.json");
  writeFileSync(file, JSON.stringify(script));
  // watches: the real start of a program, so that the test can end it.
  const start: Start = (program) => {
    const child = startProgram(program);
    children.push(child);
    return child;
  };
  return new ProgramRecorder(
    { command: process.execPath, args: [STAND_IN, file] },
    start,
    patience,
  );
}
async function heard(from: AsyncIterable<RecordedEvent>, into: RecordedEvent[] = []) {
  for await (const event of from) into.push(event);
  return into;
}
const code = (value: string) => expect.objectContaining({ code: value });
const hasEnded = () =>
  children.every((child) => child.exitCode !== null || child.signalCode !== null);
const WORK = events(...inApp("Shop", "Order"), click("Export"));

/** stands in: the start of a program that would see the screen of a person. A test in which it is called has failed. */
const nobody: Start = (program) => {
  throw new Error(`${program.command} was started`);
};

describe("the real recorder", () => {
  it.each([
    ["nobody has set a switch", []],
    ["the switch has its first value", recordFlagRows("2026-03-02T10:00:00.000Z")],
    ["the switch is off", rows(false)],
    ["the switch is on for one model only", rows(true, "some-model")],
    ["another switch is on", ON.map((row) => ({ ...row, flag_id: "voice.hear" }))],
  ])("starts no program when %s", async (_what, flags) => {
    const recorder = macRecorder(flags, { start: nobody, platform: "darwin" });
    await expect(heard(recorder.record(ORDER, never))).rejects.toEqual(code("ERR_RECORD_OFF"));
  });

  it("starts no program on another system, also with the switch on", async () => {
    const recorder = macRecorder(ON, { start: nobody, platform: "linux" });
    await expect(heard(recorder.record(ORDER, never))).rejects.toEqual(code("ERR_RECORD_PLATFORM"));
  });

  it("is off in every row that a first start writes", () => {
    expect(recordFlagRows("2026-03-02T10:00:00.000Z")).toMatchObject([
      { flag_id: "record.screen", value: { value: false }, default_value: { value: false } },
    ]);
  });

  it("would start this one program, and tells the list of processes nothing about the workflow", async () => {
    const asked: string[] = [];
    // stands in: the start of the program that sees the screen of a person, which no test may do.
    const start: Start = ({ command, args }) => {
      asked.push(command, ...args);
      throw new Error("not in a test");
    };
    const recorder = macRecorder(ON, { start, platform: "darwin" });
    await expect(heard(recorder.record(ORDER, never))).rejects.toThrow("not in a test");
    expect(asked).toEqual(["/usr/bin/swift", SCREEN_PROGRAM]);
  });

  it("takes no picture, hears nothing, reads no clipboard and does not ask the system for its permission by itself", () => {
    const source = readFileSync(SCREEN_PROGRAM, "utf8");
    expect(source).not.toMatch(
      /ScreenCaptureKit|CGWindowList|CGDisplay|SCStream|NSPasteboard|AVCapture|AVAudio|NSSound|UNUserNotification|CGEvent\(|CGEventPost|TrustedCheckOptionPrompt|\.characters/,
    );
    expect(source).toContain("AXIsProcessTrusted()");
  });
});

describe("a program that records", () => {
  it("is heard from the moment on that it can be seen, until the person stops it", async () => {
    const all = [...WORK, ...events(END)];
    const recorder = standIn({ lines: [READY, ...all], after: "waits" });
    expect(await heard(recorder.record(ORDER, never))).toEqual(all);
    expect(hasEnded()).toBe(true);
  });

  it("gets the order through its input", async () => {
    const [event] = events(click("ORDER"), END);
    const recorder = standIn({ lines: [READY, event ?? {}, ...events(END)], after: "waits" });
    const [first] = await heard(recorder.record(ORDER, never));
    const order = first?.type === "click" ? Buffer.from(first.name, "hex").toString("utf8") : "";
    expect(JSON.parse(order)).toEqual({ language: "el", inputs: ["Πελάτης"] });
    expect(children[0]?.spawnargs.join(" ")).not.toContain("Πελάτης");
  });

  it("that has no permission says so, and nothing is recorded", async () => {
    const recorder = standIn({
      lines: [{ type: "refused", code: "ERR_RECORD_PERMISSION" }],
      after: 3,
    });
    const all: RecordedEvent[] = [];
    await expect(heard(recorder.record(ORDER, never), all)).rejects.toEqual(
      code("ERR_RECORD_PERMISSION"),
    );
    await expect(heard(recorder.record(ORDER, never))).rejects.toThrow("Accessibility");
    expect(all).toEqual([]);
  });

  it.each<[string, Script]>([
    ["sends an event before it is visible", { lines: [...WORK], after: "waits" }],
    ["never says that it is visible", { lines: [], after: "waits" }],
  ])("is ended and not believed when it %s", async (_what, script) => {
    const recorder = standIn(script, { readyMs: 1_500, leaveMs: 200 });
    const all: RecordedEvent[] = [];
    await expect(heard(recorder.record(ORDER, never), all)).rejects.toEqual(
      code("ERR_RECORD_INVISIBLE"),
    );
    expect(all).toEqual([]);
    expect(hasEnded()).toBe(true);
  });

  it.each<[string, Script, string]>([
    [
      "is not visible any more",
      { lines: [READY, ...WORK, { type: "hidden" }], after: "waits" },
      "ERR_RECORD_INVISIBLE",
    ],
    ["dies", { lines: [READY, ...WORK], after: 1 }, "ERR_RECORDER_LOST"],
    ["ends without the key", { lines: [READY, ...WORK], after: 0 }, "ERR_RECORDER_LOST"],
    [
      "says something else",
      { lines: [READY, ...WORK, "{half"], after: "waits" },
      "ERR_RECORDER_FORM",
    ],
    [
      "sends another kind of event",
      { lines: [READY, ...WORK, { type: "dance" }], after: "waits" },
      "ERR_RECORDER_FORM",
    ],
  ])("ends the recording when it %s, and what came before is good", async (_what, script, why) => {
    const all: RecordedEvent[] = [];
    await expect(heard(standIn(script).record(ORDER, never), all)).rejects.toEqual(code(why));
    expect(all).toEqual(WORK);
    expect(hasEnded()).toBe(true);
  });

  it("does not go on after the harness has stopped it, also when it does not want to end", async () => {
    const control = new AbortController();
    const recorder = standIn({ lines: [READY, ...WORK], after: "stays" });
    const all: RecordedEvent[] = [];
    const reading = (async () => {
      for await (const event of recorder.record(ORDER, control.signal)) {
        all.push(event);
        if (all.length === WORK.length) control.abort(new Error("enough"));
      }
    })();
    await expect(reading).rejects.toThrow("enough");
    expect(all).toEqual(WORK);
    expect(hasEnded()).toBe(true);
  });

  it("is ended when nobody listens any more", async () => {
    const recorder = standIn({ lines: [READY, ...WORK], after: "waits" });
    for await (const event of recorder.record(ORDER, never)) {
      expect(event).toEqual(WORK[0]);
      break;
    }
    expect(hasEnded()).toBe(true);
  });

  it("that is not there is an error and no empty recording", async () => {
    const recorder = new ProgramRecorder({ command: join(folder, "nothing"), args: [] });
    await expect(heard(recorder.record(ORDER, never))).rejects.toEqual(code("ERR_RECORDER_LOST"));
  });
});
