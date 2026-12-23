// Refuses a call that names a file with keys, or that would write into the data of git. The kernel closes such places by
// itself. This hook says it earlier and in plain words, and it also looks at the paths that a tool of somebody else gets.
// It reads a command as a shell does, so far as that shows a name: quotes, `\`, `$'…'`, braces, stars and what stands inside
// of `$(…)`. A name that a program puts together while it runs is not seen here, and the kernel still refuses it.
import { readFileSync } from "node:fs";

// The same files as in `defaults/permissions/default.toml`.
const KEY_FILE =
  /^(?:\.env|\.env\..+|.+\.env|\.netrc|\.git-credentials|\.pypirc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)|service-account.*\.json|.+\.(?:pem|p12|pfx|jks|keystore|keychain|keychain-db|kdbx))$/;
/** Files without keys, and the way in which JavaScript names its variables. */
const SAMPLE = /^(?:\.env\.(?:example|sample|template|test)|process\.env|import\.meta\.env)$/;
const KEY_FOLDER = new Set([".ssh", ".aws", ".gnupg"]);
const KEY_IN_FOLDER = new Set([".docker/config.json", ".kube/config"]);
/** For a pattern with stars: names that it must not find, and names that say that it is about something else. */
const PROTECTED =
  ".env .env.local .env.production production.env .netrc .pgpass .pypirc .git-credentials id_rsa id_ed25519 server.pem .ssh .aws .gnupg".split(
    " ",
  );
const ORDINARY = "readme.md src docs venv ideas.md index.ts a.py .github .gitignore".split(" ");
const MAX_NAME = 255;
/** The signs of a pattern. */
const SIGNS = "*?[]{},";

/** Arguments with these names hold paths. */
const PATHS =
  /path|file|folder|dir|ur[il]|glob|notebook|^(?:from|to|src|source|dest|destination|target|root|cwd|include)$/i;
const COMMANDS = /^(?:command|cmd|argv|args)$/i;
const CODE = /^(?:script|code)$/i;
/** A text that a tool writes or looks for. A manual may speak of keys. */
const TEXTS =
  /^(?:text|contents?|body|message|title|description|comment|query|pattern|regex|old_string|new_string)$/i;

const SHELLS = /^(?:ba|z|da|k)?sh$/;
const LANGUAGES = /^(?:python[\d.]*|node|perl|ruby|php|deno|bun)$/;
const SEARCHERS = /^(?:[ef]?grep|rg|ag|ack|sed)$/;

const input = JSON.parse(readFileSync(0, "utf8"));
const writes = input.tool_class === "edit" || input.tool_class === "write";
answer(look(input.arguments, input.tool_class === "mcp" ? "word" : null));

/** The first name that is protected, anywhere in the arguments. */
function look(value, kind) {
  if (typeof value === "string") {
    if (kind === "path") return first(variantsOf(value), inPath);
    if (kind === "command") return inCommand(value);
    if (kind === "code") {
      return inCode(value) ?? (input.tool_class === "code" ? null : inCommand(value));
    }
    // Nobody knows how a tool of somebody else calls its paths, but a path is one short word.
    return kind === "word" && value.length <= 1_024 && !/\s/.test(value) ? inPath(value) : null;
  }
  if (Array.isArray(value)) return first(value, (item) => look(item, kind));
  if (typeof value !== "object" || value === null) return null;
  return first(Object.entries(value), ([name, item]) => {
    if (COMMANDS.test(name)) return look(item, "command");
    if (CODE.test(name)) return look(item, "code");
    if (TEXTS.test(name)) return look(item, null);
    return look(item, PATHS.test(name) ? "path" : kind);
  });
}

function first(items, test) {
  for (const item of items) {
    const found = test(item);
    if (found !== null) return found;
  }
  return null;
}

/** A path or an address, with every `%2E` in it. */
function inPath(path) {
  if (!path.includes("%")) return protectedName(path, /[/\\]+/);
  let plain = path;
  try {
    plain = decodeURIComponent(path);
  } catch {
    // intentionally ignored: a path may have a percent sign that means nothing
  }
  return protectedName(path, /[/\\]+/) ?? protectedName(plain, /[/\\]+/);
}

function protectedName(path, between = /\/+/) {
  let before = "";
  for (const part of path.split(between)) {
    if (part === "" || part === ".") continue;
    const name = folded(shown(part));
    if (KEY_FOLDER.has(name) || (KEY_FILE.test(name) && !SAMPLE.test(name))) return shown(part);
    if (KEY_IN_FOLDER.has(`${before}/${name}`)) return shown(part);
    if (name === ".git" && writes) return shown(part);
    if (/[*?[]/.test(part) && findsKeys(folded(part))) return shown(part);
    before = name;
  }
  return null;
}

/** As the kernel compares names: a disk of a Mac does not tell capitals from small letters, and some signs cannot be seen. */
function folded(name) {
  const plain = name
    .normalize("NFD")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "");
  return plain.toUpperCase().toLowerCase().normalize("NFC");
}

/** Whether a pattern with stars is about names like `.env`. One that also finds ordinary files is not. */
function findsKeys(pattern) {
  if (pattern.length > MAX_NAME) return false;
  const source = pattern.replace(/\[([!^]?)([^\]]+)\]|\*+|[^*]/g, (sign, not, signs) => {
    if (signs !== undefined)
      return `[${not === "" ? "" : "^"}${signs.replace(/[\\\]^[]/g, "\\$&")}]`;
    if (sign.startsWith("*")) return ".*";
    return sign === "?" ? "." : shown(sign).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  });
  let form;
  try {
    form = new RegExp(`^${source}$`, "u");
  } catch {
    // intentionally ignored: a pattern that is none finds nothing
    return false;
  }
  // A star at the begin never stands for the dot of a hidden file.
  const finds = (name) => form.test(name) && !(name.startsWith(".") && /^[*?[]/.test(pattern));
  return PROTECTED.some(finds) && !ORDINARY.some(finds);
}

/** The text of a shell. */
function inCommand(text) {
  const { rest, bodies } = withoutBodies(text);
  return first(commandsOf(rest), inOne) ?? first(bodies, inBody);
}

/** One program with its words. */
function inOne({ words, before, after }) {
  const targets = words.filter(({ isTarget }) => isTarget);
  const plain = words.filter(({ isTarget }) => !isTarget);
  while (/^(?:[{!]|then|do|else|if|while|time|\w+=.*)$/s.test(plain[0]?.form ?? "")) {
    targets.push(plain.shift());
  }
  const texts = plain.map(({ form }) => shown(form));
  const program = (texts[0] ?? "").split("/").at(-1);
  const isNested =
    (SHELLS.test(program) && texts.some((word) => /^-\w*c$/.test(word))) || program === "eval";
  if (isNested) {
    const inner = program === "eval" ? [texts.slice(1).join(" ")] : texts.slice(1);
    return first(inner, inCommand) ?? first(targets, inWord);
  }
  // What `echo` prints goes nowhere, unless another program reads it.
  const isRead = after === "|" || before === "(" || before === "`";
  const isText = onlyText(program, texts, isRead);
  return first([...targets, ...plain.filter((word, index) => word.runs || !isText(index))], inWord);
}

/** Says which words of a program are only printed or compared, so that no file is opened by them. */
function onlyText(program, words, isRead) {
  if (program === "echo" || program === "printf") return () => !isRead;
  if (program === "git") {
    if (words[1] === "check-ignore") return () => true;
    if (!["commit", "tag", "stash", "notes"].includes(words[1])) return () => false;
    return (index) =>
      /^(?:-[a-z]*m|--message)$/.test(words[index - 1]) || /^(?:-m|--message=)/.test(words[index]);
  }
  if (!SEARCHERS.test(program)) return () => false;
  const hasOwn = words.some((word) =>
    /^(?:-[A-Za-z]*[ef]|--(?:regexp|expression|file)\b.*)$/.test(word),
  );
  const at = hasOwn ? -1 : words.findIndex((word, index) => index > 0 && !word.startsWith("-"));
  return (index) => index === at;
}

/** One word: a path, `--file=x`, `HEAD:x`, `@x`, `-fx`, or a piece of code. */
function inWord({ form }) {
  return first(variantsOf(form), (one) => {
    const text = shown(one);
    if (/[\s"'`(){};]/.test(text))
      return (/[(){};=]/.test(text) ? null : protectedName(one)) ?? inCode(text);
    return first([one.replace(/^-[A-Za-z]/, ""), ...one.split(/[=:,@]+/)], (part) =>
      protectedName(part),
    );
  });
}

/** Names in the text of another language. There `options.env` is a variable, and a name of a file has quotes. */
function inCode(text) {
  for (const [, quote, name] of text.matchAll(/(["'`]?)([^\s"'`\\;|&<>(){}[\]=:,@]+)/g)) {
    if (quote === "" && /^[\p{L}_$][\p{L}\p{N}_$.]*\.env$/u.test(name)) continue;
    const found = protectedName(name);
    if (found !== null) return found;
  }
  return null;
}

/** `{a,b}` is two words. */
function variantsOf(form) {
  if (form.length > 4_096 || form.split("{").length > 8) return [form];
  const [open, done] = [[form], []];
  while (open.length > 0 && done.length < 64) {
    const one = open.pop();
    const group = [...one.matchAll(/\{([^{}]*)\}/g)].find(([, inner]) => inner.includes(","));
    if (group === undefined) done.push(one);
    else {
      const [all, inner] = group;
      const [head, tail] = [one.slice(0, group.index), one.slice(group.index + all.length)];
      open.push(...inner.split(",").map((part) => head + part + tail));
    }
  }
  return done;
}

/** A quoted star is only a star. In the form of a word such signs are kept as others, which no text has. */
function hidden(text) {
  return text.replace(/[*?[\]{},]/g, (sign) => String.fromCharCode(0xe000 + SIGNS.indexOf(sign)));
}
function shown(form) {
  return form.replace(/[\ue000-\ue006]/g, (sign) => SIGNS[sign.charCodeAt(0) - 0xe000]);
}

/** The simple commands of a text, with the sign before and after each one. */
function commandsOf(text) {
  const commands = [];
  let [words, word, before, isTarget] = [[], null, "", false];
  const add = (form, runs = false) => {
    word ??= { form: "", runs: false, isTarget };
    isTarget = false;
    word.form += form;
    word.runs ||= runs;
  };
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = (sign) => {
    endWord();
    if (words.length > 0) commands.push({ words, before, after: sign });
    [words, before] = [[], sign];
  };
  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at];
    if (sign === "\\") {
      at += 1;
      if (text[at] !== "\n") add(hidden(text[at] ?? ""));
    } else if (sign === "'" || sign === '"') {
      const isAnsi = sign === "'" && word?.form.endsWith("$") === true;
      const end = endOfQuote(text, at + 1, sign, isAnsi || sign === '"');
      const inner = text.slice(at + 1, end);
      if (isAnsi) word.form = word.form.slice(0, -1);
      const plain = sign === '"' ? inner.replace(/\\(["\\$`\n])/g, "$1") : inner;
      add(hidden(isAnsi ? decoded(inner) : plain), sign === '"' && /\$\(|`/.test(inner));
      at = end;
    } else if (/[\n;&|()`]/.test(sign)) endCommand(sign);
    else if (/\s/.test(sign)) endWord();
    else if (sign === "<" || sign === ">") {
      endWord();
      while (/[<>&|]/.test(text[at + 1] ?? "")) at += 1;
      isTarget = true;
    } else add(sign);
  }
  endCommand("");
  return commands;
}

function endOfQuote(text, from, quote, hasEscapes) {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\" && hasEscapes) at += 1;
    else if (text[at] === quote) return at;
  }
  return text.length;
}

/** The text of `$'…'`. */
function decoded(text) {
  return text.replace(
    /\\(?:x([\da-f]{1,2})|u([\da-f]{1,4})|([0-7]{1,3})|(.))/gis,
    (_all, x, u, o, other) => {
      if (other !== undefined) return other;
      return String.fromCharCode(
        o === undefined ? Number.parseInt(x ?? u, 16) : Number.parseInt(o, 8),
      );
    },
  );
}

/** Takes the texts of `<<EOF` out of a command. They are data for most programs. */
function withoutBodies(text) {
  const lines = text.split("\n");
  const last = new Map(lines.map((line, index) => [line.trim(), index]));
  const [rest, bodies] = [[], []];
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    rest.push(line);
    const mark = /(?<!<)<<(?!<)-?\s*(\\|["']?)([\w.-]+)/.exec(line);
    if (mark === null || (last.get(mark[2]) ?? 0) <= at) continue;
    const body = [];
    for (at += 1; lines[at].trim() !== mark[2]; at += 1) body.push(lines[at]);
    bodies.push({ line, isPlain: mark[1] !== "", text: body.join("\n") });
  }
  return { rest: rest.join("\n"), bodies };
}

function inBody({ line, isPlain, text }) {
  const programs = line.split(/[\s|;&()]+/).map((word) => word.split("/").at(-1));
  if (programs.some((name) => SHELLS.test(name))) return inCommand(text);
  if (programs.some((name) => LANGUAGES.test(name))) return inCode(text);
  if (isPlain) return null;
  // The shell itself runs what stands in `$(…)`, also in the middle of a text.
  return first(text.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g), ([, a, b]) => inCommand(a ?? b));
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
