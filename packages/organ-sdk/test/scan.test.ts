/** The scanner: Greek, English and mixed text pass; real-looking secrets, hidden characters and personal data are found by line. */
import { describe, expect, it } from "vitest";
import { findingsOf } from "../src/index.ts";
import { scanValue } from "../src/scan.ts";

const file = (text: string) => ({ path: "SKILL.md", bytes: new TextEncoder().encode(text) });
const codes = (text: string) =>
  findingsOf([file(text)]).map((finding) => `${finding.code}@${finding.line}`);

describe("scanner", () => {
  it("passes Greek text, English text and mixed text, with accents and final sigma", () => {
    expect(codes("Γράφε σύντομα και καθαρά.\n")).toEqual([]);
    expect(codes("Write briefly and clearly.\n")).toEqual([]);
    expect(codes("Γράφε briefly, όπως ο χρήστης θέλει.\nΤο ς τελικό: ςςς.\n")).toEqual([]);
  });

  it("finds a key-shaped secret, built at run time, on its own line", () => {
    const fake = `api_key = "${"q".repeat(24)}"`;
    expect(codes(`Γειά\n${fake}\n`)).toEqual(["ERR_SECRET@2"]);
    expect(codes(`token: ${"z".repeat(20)}\n`)).toEqual(["ERR_SECRET@1"]);
  });

  it("finds a secret under a name in quotes, in capitals and with a word before it, and the keys of other services", () => {
    const value = "q7".repeat(12);
    for (const line of [
      JSON.stringify({ password: value }),
      JSON.stringify({ "api-key": value }),
      `SERVICE_API_KEY=${value}`,
      `export ACCESS_TOKEN='${value}'`,
      `κωδικός: "${value}"`,
      `glpat-${value}`,
      `github_pat_${value.repeat(2)}`,
      `hf_${value.repeat(2)}`,
      `ASIA${"Q7".repeat(8)}`,
      `Authorization: Bearer ${value}`,
    ])
      expect(codes(`${line}\n`), line.slice(0, 12)).toEqual(["ERR_SECRET@1"]);
  });

  it("takes words about secrets for what they are", () => {
    for (const line of [
      "The token is stored in the keychain, never in a file.",
      '"prompt_cost_tokens": 1000000000000000000',
      "const token = process.env.SERVICE_TOKEN_NAME;",
      "Ο κωδικός δεν γράφεται ποτέ σε αρχείο.",
      "tokenizer: harness-tokenizer-profile-2",
    ])
      expect(codes(`${line}\n`), line).toEqual([]);
  });

  it("reads the longest line that a stranger can write without holding up the kit", () => {
    const most = 4 << 20;
    const began = performance.now();
    for (const part of [
      "a",
      "a@",
      "a.",
      "token=",
      "eyJaaaaaaaa.",
      "eyJ-",
      "+1 ",
      "Basic ",
      "/home/",
      "-----BEGIN A ",
      " ",
      "ω",
    ])
      findingsOf([file(part.repeat(Math.floor(most / Buffer.byteLength(part))))]);
    // Twelve lines of four megabytes. A pattern that goes over its line again and again needs hours for one.
    expect(performance.now() - began).toBeLessThan(120_000);
  }, 180_000);

  it("finds every sign that nobody sees", () => {
    for (const sign of [
      "\u00ad",
      "\u061c",
      "\u0085",
      "\u115f",
      "\u180e",
      "\u2028",
      "\u206a",
      "\u3164",
      "\ufff9",
      "\u{e0100}",
    ])
      expect(codes(`a${sign}b\n`), sign.codePointAt(0)?.toString(16)).toEqual([
        "ERR_HIDDEN_CHARACTER@1",
      ]);
    // An emoji with its variant is seen, and so is one that is joined from several. The same joiner between letters is not.
    const family = ["👩🏽", "👧", "❤️", "🔥"].join("\u200d");
    expect(codes(`❤️ καρδιά ${family}\n`)).toEqual([]);
    expect(codes("πα\u200dρα\n")).toEqual(["ERR_HIDDEN_CHARACTER@1"]);
    expect(codes("👧\u200d\u200d👧\n")).toEqual(["ERR_HIDDEN_CHARACTER@1"]);
  });

  it("finds a zero-width space, a bidi control and a control character, and not the tab or line feed", () => {
    expect(codes("a\u200Bb\n")).toEqual(["ERR_HIDDEN_CHARACTER@1"]);
    expect(codes("a\u202Eb\n")).toEqual(["ERR_HIDDEN_CHARACTER@1"]);
    expect(codes("a\u0007b\n")).toEqual(["ERR_HIDDEN_CHARACTER@1"]);
    expect(codes("a\tb\r\nc\n")).toEqual([]);
  });

  it("finds a home folder, a mail address and a telephone number, but not the placeholders", () => {
    const home = ["", "Users", "pat", "notes"].join("/");
    const mail = ["pat", "@", "mail.test"].join("");
    const phone = `+30 ${[6, 9, 4, 5, 5, 5, 1, 2, 3, 4].join("")}`;
    expect(codes(`${home}\n`)).toEqual(["ERR_PERSONAL_DATA@1"]);
    expect(codes(`${mail}\n`)).toEqual(["ERR_PERSONAL_DATA@1"]);
    expect(codes(`${phone}\n`)).toEqual(["ERR_PERSONAL_DATA@1"]);
    expect(codes("/Users/example/notes\n")).toEqual([]);
    expect(codes("who@example.com\n+1 555 555 0100\n")).toEqual([]);
  });

  it("refuses a file that is not UTF-8 text with ERR_ENCODING, and never reads it as words", () => {
    const binary = new Uint8Array([0x00, 0xff, 0x41, 0x00, 0x42]);
    let code: unknown;
    try {
      findingsOf([{ path: "blob.bin", bytes: binary }]);
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
    expect(code).toBe("ERR_ENCODING");
  });

  it("refuses bytes that are not valid UTF-8 even without a NUL byte", () => {
    const invalid = new Uint8Array([0x41, 0xc3, 0x28]);
    let code: unknown;
    try {
      findingsOf([{ path: "SKILL.md", bytes: invalid }]);
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
    expect(code).toBe("ERR_ENCODING");
  });
});

describe("scanValue", () => {
  const codes = (value: unknown) => scanValue("organ.json", value).map(({ code }) => code);

  it("reads the names of the members too, because a program and a model see them as they see a value", () => {
    expect(codes({ a: [{ "pa\u200bth": 1 }] })).toEqual(["ERR_HIDDEN_CHARACTER"]);
    expect(codes({ [["someone", "mail.invalid"].join("@")]: true })).toEqual(["ERR_PERSONAL_DATA"]);
    expect(codes({ [`token = "${"k".repeat(24)}"`]: {} })).toEqual(["ERR_SECRET"]);
  });

  it("reads a name together with its text, because only both of them are a key", () => {
    expect(codes({ outer: { api_key: "k9".repeat(12) } })).toEqual(["ERR_SECRET"]);
    expect(codes({ purpose: "k9".repeat(12) })).toEqual([]);
  });
});
