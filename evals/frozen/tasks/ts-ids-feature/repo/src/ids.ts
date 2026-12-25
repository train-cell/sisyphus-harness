// Identifiers for records. Callers pass a short prefix such as "inv".
export function isPrefix(text: string): boolean {
  return /^[a-z]{1,8}$/.test(text);
}
