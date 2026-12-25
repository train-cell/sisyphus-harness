/**
 * Does an answer ask something? Greek asks with `;`, the same character that ends a statement in code
 * and joins sentences in English. So a `;` counts only at the end of a Greek sentence.
 */

/** Code in backticks may hold any of these characters and asks nothing. */
function withoutCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, "x");
}

export function asksQuestion(text: string): boolean {
  // The Greek question mark U+037E is the same as `;` for Unicode: NFC turns it into one.
  const plain = withoutCode(text).normalize("NFC");
  if (/\?(?=[\s"'»”)]|$)/.test(plain)) return true;
  return [...plain.matchAll(/([^.!;·\n]*);(?=[\s"'»”)]|$)/g)].some((sentence) =>
    /\p{Script=Greek}/u.test(sentence[1] ?? ""),
  );
}
