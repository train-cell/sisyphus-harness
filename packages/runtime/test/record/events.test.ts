/** The form of a recorded event file (plan §9.2). */
import { describe, expect, it } from "vitest";
import { MAX_EVENTS, readRecording } from "../../src/record/events.ts";
import { click, END, events, fileOf, HEADER, inApp, textOf } from "./support.ts";

const code = (act: () => unknown): string => {
  try {
    act();
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
  return "no error";
};

describe("a recorded event file", () => {
  it.each(["invoice-el", "report-en"])("is read with its header and every event: %s", (name) => {
    const { header, events: read, isWhole } = readRecording(textOf(name));
    expect(header.recording_id).toBe(`rec-${name}`);
    expect(isWhole).toBe(true);
    expect(read).toHaveLength(textOf(name).trim().split("\n").length - 1);
  });

  it("that was cut off in the middle of a line keeps what is whole and says so", () => {
    const text = textOf("invoice-el");
    const cut = readRecording(text.slice(0, text.indexOf('"Εξαγωγή')));
    expect(cut.isWhole).toBe(false);
    expect(cut.events.at(-1)).toMatchObject({ title: "Τιμολόγιο - Δοκιμή ΑΕ" });
  });

  it("without its end is not whole, also when its last line is", () => {
    const text = fileOf(HEADER, events(...inApp("Notes", "A"), click("Save")));
    expect(readRecording(text)).toMatchObject({ isWhole: false, events: { length: 3 } });
  });

  it("with only a header is an empty recording and no error", () => {
    expect(readRecording(fileOf(HEADER, []))).toMatchObject({ events: [], isWhole: false });
    expect(readRecording(fileOf(HEADER, events(END)))).toMatchObject({ events: { length: 1 } });
  });

  it("in another form is refused with the number of its line and without its words", () => {
    const wrong: [string, string][] = [
      ["", "line 1"],
      ["no json\n", "line 1"],
      ['{"record":2}\n', "line 1"],
      [`${fileOf(HEADER, [])}{"type":"dance","at":"2026-03-02T10:00:00.000Z"}\n{}\n`, "line 2"],
      [`${fileOf(HEADER, [])}{"type":"click","role":"button"}\n{}\n`, "line 2"],
      [`${fileOf(HEADER, [])}{"secret-word\n${JSON.stringify(events(END)[0])}\n`, "line 2"],
    ];
    for (const [text, place] of wrong) {
      expect(code(() => readRecording(text))).toBe("ERR_RECORD_FORM");
      expect(() => readRecording(text)).toThrow(place);
      expect(() => readRecording(text)).not.toThrow(/dance|secret-word/);
    }
  });

  it("has an end to its length", () => {
    const many = events(...Array.from({ length: MAX_EVENTS + 1 }, () => click("Next")));
    expect(code(() => readRecording(fileOf(HEADER, many)))).toBe("ERR_RECORD_TOO_LONG");
  });
});
