/** One person has one spelling in every message, however WhatsApp or the owner writes the number (plan H15, M6.4 brief). */
import { describe, expect, it } from "vitest";
import { canonicalId, chatKindOf } from "../../src/whatsapp/identity.ts";

/** The parts of the test number: its country code, and what is dialled inside the country. */
const COUNTRY = "1";
const INLAND = "555 555 0100";

describe("identity", () => {
  it("the forms of one person are one person", () => {
    const forms = [
      "+1 555 555 0100",
      "+1-555-555-0100",
      "15555550100",
      "15555550100@s.whatsapp.net",
      "15555550100:7@s.whatsapp.net",
    ];
    const spelled = new Set(forms.map((form) => canonicalId(form)));
    expect([...spelled]).toEqual(["15555550100"]);
  });

  it("a LID is a person only when the owner has written the alias for it", () => {
    expect(canonicalId("12345678901234@lid")).toBe("lid:12345678901234");
    const aliases = new Map([["lid:12345678901234", "15555550100"]]);
    expect(canonicalId("12345678901234@lid", aliases)).toBe("15555550100");
    expect(canonicalId("+1 555 555 0100", aliases)).toBe("15555550100");
  });

  it("a group is a group and never a person", () => {
    const group = "120363000000000000@g.us";
    expect(chatKindOf(group)).toBe("group");
    expect(canonicalId(group)).toBe("group:120363000000000000@g.us");
    expect(chatKindOf("15555550100@s.whatsapp.net")).toBe("private");
    expect(chatKindOf("12345678901234@lid")).toBe("private");
  });

  it("text that is no identifier is refused, Greek and English alike", () => {
    for (const text of [
      "",
      "   ",
      "Γιάννης",
      "Giannis",
      "me",
      "owner@example.com",
      "+",
      "1".repeat(40),
    ])
      expect(canonicalId(text)).toBeUndefined();
  });

  it("the ways in which people write one number, with 00 or with the (0) of a letterhead, are that number and no second person", () => {
    for (const text of [
      `00${COUNTRY}${INLAND}`,
      `00 ${COUNTRY} ${INLAND}`,
      `+${COUNTRY} (0) ${INLAND}`,
      `+${COUNTRY}(0)${INLAND}`,
      `00${COUNTRY} (0)${INLAND}`,
    ])
      expect(canonicalId(text), text).toBe("15555550100");
  });

  it("a number without its country code is nobody's number: it is refused and never taken for another person", () => {
    // No country code begins with 0, so WhatsApp has no such account, and the owner has to hear that the number is not whole.
    for (const text of [
      `0${INLAND}`,
      `+0${INLAND}`,
      `0${INLAND.replaceAll(" ", "")}@s.whatsapp.net`,
      `(0)${INLAND}`,
      `${COUNTRY} (0)${INLAND}`,
    ])
      expect(canonicalId(text), text).toBeUndefined();
  });

  it("digits of another script are not digits of a number: they are refused, not guessed", () => {
    for (const text of ["١٥٥٥٥٥٥٠١٠٠", "１５５５５５５０１００", "1555555O1OO"])
      expect(canonicalId(text), text).toBeUndefined();
  });

  it("a number written with spaces around it is the same number", () => {
    expect(canonicalId("  +1 555 555 0100  ")).toBe("15555550100");
  });
});
