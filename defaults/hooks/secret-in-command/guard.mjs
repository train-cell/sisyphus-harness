// Refuses a command that has a credential in its text: it would stand in the record of the run, in the list of processes and
// in the conversation. The answer says what kind it is and never repeats it.
import { readFileSync } from "node:fs";

const CREDENTIALS = [
  ["a private key", /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY-----/],
  ["an API key", /\bsk-(?:ant-|proj-|or-|svcacct-)?[A-Za-z0-9_-]{20}/],
  [
    "an API key",
    /\b(?:AIza[A-Za-z0-9_-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|(?:hf|npm)_[A-Za-z0-9]{30})/,
  ],
  [
    "an access token",
    /\b(?:gh[opusr]_[A-Za-z0-9]{30}|github_pat_[A-Za-z0-9_]{40}|glpat-[\w-]{20})/,
  ],
  [
    "an access token",
    /\b(?:xox[abeoprs]-[A-Za-z0-9-]{10}|eyJ[\w-]{8,2000}\.eyJ[\w-]{8,4000}\.[\w-]{16})/,
  ],
  [
    "a password in an address",
    /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@'"]{0,80}:[^\s/@'"${]{3,200}@/i,
  ],
  ["a token in a header", /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_.~=-]{16}/],
];
/** `password=…` can also be a harmless word, so a person decides. A variable is no secret: its value is not in the text. */
const ASSIGNED =
  /(?:password|passwd|secret|api[_-]?key|token|κωδικ(?:ός|ος|ό|ο))["']?\s{0,4}[=:]\s{0,4}["']?(?![$<{(]|process\.|os\.|env\b)[^\s"'()]{8}/iu;

const input = JSON.parse(readFileSync(0, "utf8"));
const texts = textsIn(input.arguments);
const found = CREDENTIALS.find(([, form]) => texts.some((text) => form.test(text)));

if (found !== undefined) {
  answer("deny", `the text holds ${found[0]}. Use a stored secret or a variable instead`);
} else if (texts.some((text) => ASSIGNED.test(text.normalize("NFC")))) {
  answer("ask", "the text looks as if a password or a token stands in it");
} else {
  answer("allow", "no credential is in the text");
}

function textsIn(value) {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  // `{"token": "…"}` is an assignment too.
  return Object.entries(value).flatMap(([name, item]) =>
    typeof item === "string" ? [item, `${name}=${item}`] : textsIn(item),
  );
}

function answer(action, reason) {
  process.stdout.write(JSON.stringify({ action, reason }));
}
