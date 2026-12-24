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
