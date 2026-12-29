/** What the voice program says it has, asked of the real program (`python -m harness_voice`, operation `status`). The status starts no engine
 * and gives no sound, so these tests need no model, no microphone and no loudspeaker. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { voiceStatusAsked, voiceStatusOf } from "../../src/work/voice.ts";

const homes: string[] = [];
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

function homeWith(settings?: string): string {
  const home = mkdtempSync(join(tmpdir(), "voice-home-"));
  homes.push(home);
  if (settings !== undefined) {
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(join(home, "config", "voice.json"), settings);
  }
  return home;
}

describe("what the voice program says it has", () => {
  it("says the engines that are there and those that are not, for a home that has no settings", async () => {
    const status = await voiceStatusAsked(homeWith());
    // The default speech is the voice of the system: it is there, so nothing is missing for it.
    expect(status.speech.map((one) => one.name)).toEqual(["system voice"]);
    expect(status.speech[0]).toMatchObject({ el: "", en: "", is_checked: false });
    expect(status.hearing).toEqual([]);
    expect(typeof status.ffmpeg).toBe("boolean");
    expect(status.wall.length).toBeGreaterThan(0);
  });

  it("says what is missing for a hearing engine that the settings name, and starts none", async () => {
    const home = homeWith(
      JSON.stringify({
        hearing: [{ kind: "whisper.cpp", model: "/nowhere/ggml-small.bin" }],
        speech: [{ kind: "system" }],
      }),
    );
    const status = await voiceStatusAsked(home);
    expect(status.hearing).toHaveLength(1);
    expect(status.hearing[0]?.name).toBe("whisper.cpp");
    expect(status.hearing[0]?.missing.length).toBeGreaterThan(0);
    expect(status.hearing[0]?.is_checked).toBe(false);
  });

  it("refuses a settings file that is not right with the program's own words, not with an empty list", async () => {
    await expect(voiceStatusAsked(homeWith('{"hearing": 5}'))).rejects.toMatchObject({
      code: "ERR_VOICE_SETTINGS",
      el: expect.stringContaining("config/voice.json"),
      en: expect.stringContaining("config/voice.json"),
    });
  });

  it("refuses an answer that is not the form of the status", () => {
    expect(() => voiceStatusOf({ hearing: "none" })).toThrow();
    expect(() => voiceStatusOf(null)).toThrow();
    expect(
      voiceStatusOf({
        hearing: [],
        speech: [{ name: "system voice", el: "", en: "", license: "", is_checked: false }],
        ffmpeg: true,
        wall: "sandbox-exec",
      }).speech,
    ).toHaveLength(1);
  });
});
