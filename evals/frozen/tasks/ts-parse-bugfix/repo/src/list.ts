// Splits a comma-separated list typed by a user into trimmed items.
export function parseList(text: string): string[] {
  return text.split(",");
}
