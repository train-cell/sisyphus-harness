const PLAIN = /[\p{L}\p{N}_./:=@%+,-]/u;

/** The words of one plain command. Null when a shell would do anything else with the text than to start one program with these words. */
export function plainWords(shell: string): string[] | null {
  const words: string[] = [];
  let open: string | null = null;
  for (let at = 0; at < shell.length; ) {
    const sign = shell[at] as string;
    if (sign === " ") {
      if (open !== null) words.push(open);
      open = null;
      at += 1;
    } else if (sign === "'" || sign === '"') {
      const end = shell.indexOf(sign, at + 1);
      const inside = shell.slice(at + 1, end);
      // Between double quotes a shell still puts something else in the place of these.
      if (end < 0 || /\p{Cc}/u.test(inside) || (sign === '"' && /[$`\\!]/.test(inside)))
        return null;
      open = (open ?? "") + inside;
      at = end + 1;
    } else if (PLAIN.test(sign)) {
      open = (open ?? "") + sign;
      at += 1;
    } else return null;
  }
  if (open !== null) words.push(open);
  return words.length === 0 ? null : words;
}
