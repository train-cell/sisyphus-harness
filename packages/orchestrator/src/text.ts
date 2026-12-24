/** The end of a text that is too long, with a line that says so: the last words of an answer say most. */
export function endOf(text: string, most: number): string {
  const whole = text.toWellFormed();
  if (whole.length <= most) return whole;
  return `(the beginning is left out)\n${whole.slice(-most).toWellFormed()}`;
}

/** The beginning of a text that is too long, for a change that somebody reads from the top. */
export function beginningOf(text: string, most: number, rest: string): string {
  const whole = text.toWellFormed();
  return whole.length <= most ? whole : `${whole.slice(0, most).toWellFormed()}\n${rest}`;
}

/** One line of the record has 64 KiB for everything, and a letter can need several of them. */
export const LINE_BYTES = 56 * 1024;

/** As the record writes it. */
export const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** The end of a text, as much of it as has room in one line of the record beside what stands there too. */
export function endInLine(text: string, most: number, beside: unknown): string {
  const room = LINE_BYTES - bytesOf(beside);
  let letters = most;
  while (letters > 100 && bytesOf(endOf(text, letters)) > room) letters = Math.floor(letters / 2);
  return endOf(text, letters);
}
