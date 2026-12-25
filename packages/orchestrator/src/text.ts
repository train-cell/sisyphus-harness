/** The end of a text that is too long, with a line that says so: the last words of an answer say most. */
export function endOf(text: string, most: number): string {
  const whole = text.toWellFormed();
  if (whole.length <= most) return whole;
  return `(the beginning is left out)\n${whole.slice(-most).toWellFormed()}`;
}

/** One line of the record has 64 KiB for everything. This is what one text or one part may have of it. */
export const LINE_BYTES = 56 * 1024;

/** The bytes in the record. A letter can need several of them. */
export const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** The same as `endOf`, for a text that may have so many bytes in the record. */
export function endWithin(text: string, most: number): string {
  const whole = text.toWellFormed();
  if (bytesOf(whole) <= most) return whole;
  // Room for the line that says so.
  let [none, all] = [0, Math.min(whole.length, most)];
  while (none < all) {
    const some = Math.ceil((none + all) / 2);
    if (bytesOf(whole.slice(-some)) <= most - 40) none = some;
    else all = some - 1;
  }
  return endOf(whole, none);
}

/** The beginning of a text that is too long, for a change that somebody reads from the top. */
export function beginningOf(text: string, most: number, rest: string): string {
  const whole = text.toWellFormed();
  return whole.length <= most ? whole : `${whole.slice(0, most).toWellFormed()}\n${rest}`;
}
