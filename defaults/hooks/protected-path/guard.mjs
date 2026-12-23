// Refuses a call that names a file with keys, or that would write into the data of git. The kernel closes such places by
// itself. This hook says it earlier and in plain words, and it also looks at the paths that a tool of somebody else gets.
import { readFileSync } from "node:fs";

const KEY_FILE =
  /^(?:\.env|\.env\..+|.+\.env|\.netrc|\.git-credentials|\.pypirc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|p12|pfx|jks|keystore|keychain|keychain-db|kdbx))$/;
/** Files without keys, and the way in which JavaScript names its variables. */
const SAMPLE = /^(?:\.env\.(?:example|sample|template|test)|process\.env|import\.meta\.env)$/;
const KEY_FOLDER = new Set([".ssh", ".aws", ".gnupg", ".kube", ".docker"]);
/** Arguments with these names hold paths. A text that a tool writes is not one of them, so a manual may speak of keys. */
const PATHS =
  /^(?:paths?|files?|file_?paths?|folders?|dir|directory|cwd|from|to|source|destination|target|root)$/i;
const COMMANDS = /^(?:command|cmd|argv|script)$/i;

const input = JSON.parse(readFileSync(0, "utf8"));
const writes = input.tool_class === "edit" || input.tool_class === "write";
answer(look(input.arguments, null));

/** The first name that is protected, anywhere in the arguments. */
function look(value, kind) {
  if (typeof value === "string") {
    if (kind === "path") return protectedName(value);
    if (kind !== "command") return null;
    // The words of a command, also those behind `=`, `:` and `@`, and without their quotes.
    return first(value.split(/[\s'"`\\;|&<>(){}=:,@]+/), protectedName);
  }
  if (Array.isArray(value)) return first(value, (item) => look(item, kind));
  if (typeof value !== "object" || value === null) return null;
  return first(Object.entries(value), ([name, item]) => {
    if (PATHS.test(name)) return look(item, "path");
    return look(item, COMMANDS.test(name) ? "command" : kind);
  });
}

function first(items, test) {
  for (const item of items) {
    const found = test(item);
    if (found !== null) return found;
  }
  return null;
}

function protectedName(path) {
  for (const part of path.split(/[/\\]+/)) {
    // A disk of a Mac does not tell capitals from small letters.
    const name = part.normalize("NFC").toLowerCase();
    if (KEY_FOLDER.has(name) || (KEY_FILE.test(name) && !SAMPLE.test(name))) return part;
    if (name === ".git" && writes) return part;
  }
  return null;
}

function answer(name) {
  const decision =
    name === null
      ? { action: "allow", reason: "no protected place is named" }
      : {
          action: "deny",
          reason: `${[...name].slice(0, 80).join("")} is protected: it holds keys or the data of git`,
        };
  process.stdout.write(JSON.stringify(decision));
}
