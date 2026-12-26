/**
 * One spelling for each person and each chat on WhatsApp (plan H15: allowed senders are a WhatsApp ID or a phone number). The same person
 * can come as a phone number, as a number with `@s.whatsapp.net` and a device after a colon, or as a `@lid` that WhatsApp uses for privacy.
 * The rules compare exact strings, so the forms are made one before anything is compared. A `@lid` is a person only when the owner has
 * written its alias: nothing here guesses it.
 */

/** A number with its country code. No country code begins with 0, so a number that does is not whole: WhatsApp has no such account. */
const PHONE_DIGITS = /^[1-9]\d{6,14}$/;
const LID_DIGITS = /^\d{1,20}$/;
const GROUP_ID = /^[\d-]{5,40}$/;
/** Signs that people write around a number: spaces, dashes, dots and brackets. */
const AROUND_NUMBER = /[\s\-.()]/g;
/** What stands before the country code: a `+`, or the 00 that is dialled in its place. */
const ABROAD = /^(?:\+|00)/;
/** A letterhead writes `+44 (0)20 …`: the 0 in brackets is for calls inside the country, and is left out behind the country code. */
const INLAND_ZERO = /^((?:\+|00)[\d\s]+)\(\s*0\s*\)/;

/**
 * The one spelling of an ID, or undefined when the text is no ID. A person's number is its digits; a `@lid` is `lid:` and its digits, or the
 * digits of the alias that the owner has written for it; a group is `group:` and its ID.
 */
export function canonicalId(
  text: string,
  aliases: ReadonlyMap<string, string> = new Map(),
): string | undefined {
  const value = text.trim().normalize("NFC");
  const at = value.lastIndexOf("@");
  if (at === -1) {
    const whole = value.replace(INLAND_ZERO, "$1");
    // Without a country code before it, the 0 says that the number is not whole. Leaving it out would name another person.
    if (/\(\s*0\s*\)/.test(whole)) return undefined;
    const digits = whole.replace(AROUND_NUMBER, "").replace(ABROAD, "");
    return PHONE_DIGITS.test(digits) ? digits : undefined;
  }
  const domain = value.slice(at + 1);
  // The part after a colon is the device of the account, and it belongs to the same person.
  const local = value.slice(0, at).replace(/:\d+$/, "");
  if (domain === "s.whatsapp.net") return PHONE_DIGITS.test(local) ? local : undefined;
  if (domain === "lid") {
    if (!LID_DIGITS.test(local)) return undefined;
    return aliases.get(`lid:${local}`) ?? `lid:${local}`;
  }
  if (domain === "g.us") return GROUP_ID.test(local) ? `group:${local}@g.us` : undefined;
  return undefined;
}

/** `group` for an ID of a group, and `private` for a person. Undefined when the text is no ID. */
export function chatKindOf(text: string): "private" | "group" | undefined {
  const canonical = canonicalId(text);
  if (canonical === undefined) return undefined;
  return canonical.startsWith("group:") ? "group" : "private";
}
