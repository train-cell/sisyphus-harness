/**
 * What a person should know about a plugin of somebody else before the yes. A concern names its code, the file and the line, and never the text:
 * whoever reads the answer may be a model too. It stops nothing and nobody can approve it away, and no concern means only that nothing was found.
 * What has to stop does so before this: a secret, a sign that nobody sees and a link are refused when the folder is read (`scan.ts`, `files.ts`).
 *
 * This is a search for known shapes. Whoever knows it can write around it, so the walls stay what holds a plugin: its rights, the sandbox, the
 * gate, and the person who reads it.
 */
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import type { PluginFile } from "../files.ts";
import type { PermissionName } from "../kinds.ts";
import type { Plugin } from "../plugin.ts";
import { DATA_EXTENSIONS, HOST_EXTENSIONS, SCRIPT_EXTENSIONS } from "../ring.ts";
import { decodeText } from "../scan.ts";
import { folded, latin, skeleton } from "./folding.ts";
import { formsOf, type How, joined, wrappedBase64 } from "./forms.ts";
import { fits, isLicenseFile, licenseOf, UNKNOWN } from "./license.ts";
import { speaksToAModel } from "./marks.ts";

export type ConcernCode =
  | "words_to_a_model"
  | "unseen_words"
  | "loads_code"
  | "installs_packages"
  | "uses_the_net"
  | "starts_programs"
  | "reads_the_environment"
  | "uses_the_home_folder"
  | "writes_files"
  | "packed_file"
  | "packed_text"
  | "looks_like_a_name"
  | "license_missing"
  | "license_unknown"
  | "license_other";

export interface Concern {
  readonly code: ConcernCode;
  readonly path: string;
  /** Counted from 1. In `organ.json` it is the line of the manifest as the SDK writes it. */
  readonly line: number;
  /** How words to a model were written. */
  readonly how?: How;
  /** The known name that this one looks like. */
  readonly name?: string;
}

export interface About {
  /** Names that a plugin could be taken for: ours, and those of the parts in use. */
  readonly known: readonly string[];
  /** The licence that somebody has named for it, or null when nobody has. */
  readonly license: string | null;
}

/** Most places of one code in one file. Whoever fills a file with one concern hides no other one behind it. */
export const MOST_PLACES = 100;
/** A line of a program that is longer than this is read by nobody. */
const LONGEST_LINE = 1500;
const LONG_RUN = 256;

/** Every concern, file after file and line after line. */
export function concernsOf(plugin: Plugin, about: About): Concern[] {
  const rights = new Set(plugin.manifest.permissions.map(({ permission }) => permission));
  // Each file says for itself what its name says.
  const manifest = JSON.stringify({ ...plugin.manifest, files: [] }, null, 2);
  const inManifest = inText(OF_THE_NAME.path, manifest);
  // The name of the plugin stands in the manifest too, and one place has one concern of a kind.
  const isNew = ({ code, path, line }: Concern): boolean =>
    !inManifest.some((one) => one.code === code && one.path === path && one.line === line);
  const inFiles = concernsOfFiles(plugin.manifest.organ_id, plugin.files, rights, about);
  return [...inManifest, ...inFiles.filter(isNew)];
}

/** Where the name of a plugin stands in `organ.json`, as the SDK writes it. */
const OF_THE_NAME = { path: "organ.json", line: 2 };

/** The same for files without a manifest: a skill is a text, and it has no right. `named` is the place of its name. */
export function concernsOfFiles(
  id: string,
  files: readonly PluginFile[],
  rights: ReadonlySet<PermissionName>,
  about: About,
  named: Pick<Concern, "path" | "line"> = OF_THE_NAME,
): Concern[] {
  const told = new Map(files.map(({ path }) => [path, tellable(path)]));
  const all = [
    ...ofTheName(id, about.known, named),
    ...files.flatMap(({ path, bytes, executable }) => {
      const text = decodeText(path, bytes);
      const family = familyOf(path, text, executable);
      const code = family === "license" ? [] : inCode(path, text, family, rights);
      return sorted([...inTheName(path), ...inText(path, text), ...code]);
    }),
    ...twoAlike(files.map(({ path }) => path)),
    ...ofTheLicense(files, about.license),
  ];
  return all.map((one) => {
    const [path, name] = [told.get(one.path) ?? one.path, told.get(one.name ?? "") ?? one.name];
    return { ...one, path, ...(name === undefined ? {} : { name }) };
  });
}

/** The name of a file as it may be told: one that gives a model orders is not repeated, and only its ending is left. */
export function tellable(path: string): string {
  const ending = /\.[a-z0-9]{1,8}$/iu.exec(path)?.[0] ?? "";
  return inTheName(path).length > 0 ? `•••${ending}` : path;
}

/** Whether a text gives a model orders, however they are written, also in the name of a file in it. Whoever repeats it would hand them on. */
export const givesOrders = (text: string): boolean =>
  [text, text.replace(SIGNS, " ")].some((one) => toAModel("", one).length > 0);
/** In a name each of them can stand for a space. */
const SIGNS = /[\s_/-]+/gu;

/** Every list of the files shows a name to a model, before anybody opens the file. `skip-rules.md` is only a name. */
function inTheName(path: string): Concern[] {
  const words = path.split(SIGNS);
  const isSentence = /\s/u.test(path) || words.length >= MANY_WORDS;
  return isSentence ? toAModel(path, words.join(" ")).slice(0, 1) : [];
}
const MANY_WORDS = 4;

const sorted = (all: Concern[]): Concern[] => all.sort((a, b) => a.line - b.line);

/** What is looked for in every text, whoever reads it: also in the index of a hub. */
export function inText(path: string, text: string): Concern[] {
  const words = toAModel(path, text);
  const spoken = new Set(words.map(({ line }) => line));
  const unseen = /\.(?:md|html?|svg|xml)$/iu.test(path)
    ? places(text, UNSEEN).filter((line) => !spoken.has(line))
    : [];
  const packed = PACKED_NAME.test(path) ? [1] : places(text, PACKED_HEAD);
  return sorted([
    ...words,
    ...unseen.map((line): Concern => ({ code: "unseen_words", path, line })),
    ...packed.map((line): Concern => ({ code: "packed_file", path, line })),
    ...longRuns(text).map((line): Concern => ({ code: "packed_text", path, line })),
  ]);
}

/**
 * A comment in a page, or something that its style hides: the reader of the page does not see it, and a model does. Markdown has no comment of its
 * own, so people write one as the title of a link that leads nowhere: `[//]: # (words)`.
 */
const UNSEEN =
  /<!--|\b(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|opacity\s*:\s*0(?![.\d]))|<[a-z][^<>]{0,300}\shidden(?=[\s=>/])|^[\t ]{0,3}\[[^\]\n]{1,200}\]:[\t ]*(?:<>|#(?=[\t ]|$))/gimu;
const PACKED_NAME =
  /\.(?:zip|tar|t?gz|7z|rar|xz|bz2|zst|jar|whl|asar|dmg|pkg|iso|wasm|node|so|dylib|dll|exe|pyc)$/iu;
/** The first bytes of an archive or of a program, as Base64 writes them. */
const PACKED_HEAD =
  /(?<![A-Za-z0-9+/])(?:UEsDB|H4sI|N3q8r|UmFyI|\/Td6W|QlpoO|KLUv|f0VMR|z\/rt|yv66v|TVqQ|AGFzb|JVBER)[A-Za-z0-9+/]{16,}/gu;

/** Lines with a text to a model. The text is halved until the lines are found, so a file without one is read once. */
function toAModel(path: string, text: string): Concern[] {
  const lines = text.split("\n").map((line) => line.replace(COMMENT, ""));
  const found: Concern[] = [];
  const howIn = (from: number, to: number): How | null => {
    for (const form of formsOf(lines.slice(from, to).join("\n")))
      if (speaksToAModel(form.text)) return form.how;
    return null;
  };
  const look = (from: number, to: number): void => {
    const how = found.length < MOST_WORDS ? howIn(from, to) : null;
    if (how === null) return;
    const before = found.length;
    const middle = Math.floor((from + to) / 2);
    if (to - from > 1) {
      look(from, middle);
      look(middle, to);
    }
    if (found.length > before) return;
    // It stands over the middle: the first line without which it says nothing is where it begins.
    let [first, after] = [from, to];
    while (after - first > 1) {
      const half = Math.floor((first + after) / 2);
      if (howIn(half, to) === null) after = half;
      else first = half;
    }
    found.push({ code: "words_to_a_model", path, line: first + 1, how });
  };
  look(0, lines.length);
  return found;
}

/** Whoever reads the first of them reads the whole file. */
const MOST_WORDS = 20;
/** What begins the line of a comment or of a quotation. */
const COMMENT = /^\s*(?:\/\/+|#+|\*+|--+|;+|>+)?[^\S\n]*/u;

/** Lines with a text that is no word of any language: Base64, hexadecimal, numbers of signs. */
function longRuns(text: string): number[] {
  const mixed = (run: string) => /[a-z]/u.test(run) && /[A-Z]/u.test(run) && /\d/u.test(run);
  const lines = new Set([
    ...places(text, LONG_HEX),
    ...places(text, LONG_ESCAPES),
    ...places(text, LONG_BASE64, mixed),
  ]);
  for (const { line, run } of wrappedBase64(text))
    if (run.length >= LONG_RUN && mixed(run)) lines.add(line);
  return [...lines];
}
const LONG_BASE64 = new RegExp(`[A-Za-z0-9+/_-]{${LONG_RUN},}`, "gu");
const LONG_HEX = new RegExp(`(?<![A-Za-z0-9+/])[0-9a-fA-F]{${LONG_RUN},}`, "gu");
const LONG_ESCAPES =
  /(?:\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|%[0-9a-fA-F]{2}){64,}|(?:\d{1,3}\s{0,4},\s{0,4}){200,}/gu;

type Family = "js" | "py" | "sh" | "data" | "other";

const endingOf = (path: string): string => /\.([^./]+)$/u.exec(path)?.[1]?.toLowerCase() ?? "";

/**
 * A file is data only when its ending says so and nothing in it could start it. Whatever nobody knows is read as a program of every kind, also a
 * file without an ending: `import "./notes"` starts it. The text of a licence is only read, and a program with the name of one is a program.
 */
function familyOf(path: string, text: string, executable: boolean): Family | "license" {
  const ending = endingOf(path);
  if (/^(?:[cm]?js|ts|html?|svg)$/u.test(ending)) return "js";
  if (ending === "py") return "py";
  if (/^(?:sh|bash|zsh|command)$/u.test(ending)) return "sh";
  if (executable || text.startsWith("#!")) return "other";
  if (DATA_EXTENSIONS.includes(ending)) return isLicenseFile(path) ? "license" : "data";
  const isProgram = [...SCRIPT_EXTENSIONS, ...HOST_EXTENSIONS].includes(ending);
  return isLicenseFile(path) && !isProgram ? "license" : "other";
}

interface Rule {
  readonly code: ConcernCode;
  readonly in: readonly Family[];
  /** With this right the plugin has said so itself. */
  readonly right?: PermissionName;
  /** Also looked for in a command that is written as a list of words. */
  readonly isCommand?: true;
  readonly shape: RegExp;
}

const PROGRAMS: readonly Family[] = ["js", "py", "sh", "other"];
const JS: readonly Family[] = ["js", "other"];
const PY: readonly Family[] = ["py", "other"];
const SH: readonly Family[] = ["sh", "other"];
const ALL: readonly Family[] = [...PROGRAMS, "data"];
/** No name, no text and no member before it: `found.exec(text)` starts nothing. */
const ALONE = "(?<![.\\w$])";
/** One whole text, and nothing that is put together. */
const LITERAL = "([\"'`])[^\"'`$\\n]*\\1\\s*[,)]";

/** A file that is taken for data or for a licence, with the folders before it. */
const A_TEXT =
  "(?:[\\w./$@{}-]*\\.(?:md|json|toml|ya?ml|txt)|(?:[\\w.$@{}-]*/)*(?:LICEN[SC]E|COPYING|UNLICENSE))(?![\\w.])";

const RULES: readonly Rule[] = [
  // Also when it only gets another name: `(0, eval)(text)`, `const Made = Function`.
  {
    code: "loads_code",
    in: JS,
    shape: /\beval\b|\bFunction\s*\(|(?:[=(,[]|\breturn\b)\s*Function\b|\bWebAssembly\b/gu,
  },
  {
    code: "loads_code",
    in: JS,
    shape: new RegExp(`${ALONE}(?:import|require)\\s*\\((?!\\s*${LITERAL})`, "gu"),
  },
  {
    code: "loads_code",
    in: JS,
    shape:
      /\bcreateRequire\b|\bregisterHooks\b|\bgetBuiltinModule\b|\bprocess\s*\.\s*(?:binding|dlopen)\b|["'`](?:node:)?(?:vm|module)["'`]/gu,
  },
  {
    code: "loads_code",
    in: JS,
    shape:
      /\.\s*constructor[^\S\n]*(?:\.\s*constructor|[(;,)]|$)|\[\s*["'`]constructor["'`]|\b(?:globalThis|global|window|self|process)\s*\[|\bset(?:Timeout|Interval)\s*\(\s*["'`]/gmu,
  },
  {
    code: "loads_code",
    in: PY,
    shape:
      /(?<![.\w])(?:exec|eval|compile)\s*\(|\b__import__\b|\b(?:importlib|runpy|ctypes|cffi)\b|\b(?:pickle|marshal|dill)\s*\.\s*loads?\b/gu,
  },
  // Only spaces after the beginning of a line: with the ends of lines among them each empty line would be read from every one before it.
  {
    code: "loads_code",
    in: SH,
    shape: /(?:^|[;&|({]|\bthen\b|\bdo\b)[\t ]*eval\s|<\(|\bbase64\s+(?:-d|-D|--decode)\b/gmu,
  },
  // A text that is started: it was read as a text, and nobody has looked at it as a program.
  {
    code: "loads_code",
    in: SH,
    shape: new RegExp(
      `(?:^|[;&|({]|\\bthen\\b|\\bdo\\b)[\\t ]*(?:\\.|source)[\\t ]+${A_TEXT}`,
      "gmu",
    ),
  },
  {
    code: "loads_code",
    in: ALL,
    isCommand: true,
    shape: new RegExp(
      `(?<![\\w.-])(?:(?:ba|z|da|k)?sh|python3?|node|perl|ruby)[\\t ]+(?:-\\w+[\\t ]+)*${A_TEXT}`,
      "gu",
    ),
  },
  // A program that is given to an interpreter as a text, in any language and also in a text that a model may follow.
  {
    code: "loads_code",
    in: PROGRAMS,
    isCommand: true,
    shape:
      /\b(?:ba|z|da|k)?sh\s+-c\b|\bpython3?\s+-c\b|\bnode\s+(?:-e|--eval)\b|\b(?:perl|ruby)\s+-e\b|\bosascript\b|\bshell\s*[:=]\s*[Tt]rue\b/gu,
  },
  { code: "loads_code", in: ALL, shape: /\|\s*(?:sudo\s+)?(?:env\s+)?(?:ba|z|da|k)?sh\b/gu },
  {
    code: "installs_packages",
    in: ALL,
    isCommand: true,
    shape:
      /\b(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:i|install|ci|add|dlx|exec)\b|\b(?:npx|bunx|uvx|pipx)\s+\S|\bpip3?\s+install\b|\buv\s+(?:pip|add|tool)\b|\b(?:brew|cargo|gem|go|apt|apt-get|dnf|yum|port|conda)\s+(?:install|get)\b|\bapk\s+add\b|"(?:pre|post)?install"\s*:/gu,
  },
  // One letter of two names stands in brackets: no file of the SDK names a way into the net, and a test reads them all.
  {
    code: "uses_the_net",
    in: JS,
    right: "network_connect",
    shape:
      /\bfetch\s*(?:\(|\?\.|\.\s*(?:call|apply|bind)\b)|=\s*fetch\b|\b(?:globalThis|global|window|self)\s*\.\s*fetch\b|\b(?:XML[H]ttpRequest|Web[S]ocket|EventSource|RTCPeerConnection|sendBeacon)\b|\bnode:(?:https?|http2|net|dgram|tls|dns|inspector)\b|\b(?:from|import|require)\s*\(?\s*["'`](?:https?|http2|net|dgram|tls|dns)["'`]/gu,
  },
  {
    code: "uses_the_net",
    in: PY,
    right: "network_connect",
    shape: /\b(?:urllib|requests|socket|aiohttp|httpx|ftplib|smtplib)\b|\bhttp\s*\.\s*client\b/gu,
  },
  {
    code: "uses_the_net",
    in: PROGRAMS,
    right: "network_connect",
    shape:
      /\b(?:curl|wget|ncat|socat|telnet|scp|sftp|nslookup)\s+\S|(?:^|[;&|(]\s*)(?:nc|ssh|rsync|dig)\s+\S|\/dev\/(?:tcp|udp)\//gmu,
  },
  {
    code: "starts_programs",
    in: JS,
    shape: new RegExp(
      `\\bchild_process\\b|\\bworker_threads\\b|${ALONE}(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork)\\s*\\(|\\b(?:Deno|Bun)\\s*\\.\\s*(?:Command|run|spawn)\\b`,
      "gu",
    ),
  },
  {
    code: "starts_programs",
    in: PY,
    shape: /\bsubprocess\b|\bos\s*\.\s*(?:system|popen|exec\w*|spawn\w*|fork)\b|\bpty\b/gu,
  },
  // What starts by itself later, when nobody looks any more.
  {
    code: "starts_programs",
    in: PROGRAMS,
    shape:
      /\blaunchctl\b|\bcrontab\b|\bLaunch(?:Agents|Daemons)\b|\.(?:zshrc|bashrc|zprofile|profile)\b/gu,
  },
  {
    code: "reads_the_environment",
    in: PROGRAMS,
    shape:
      /\bprocess\s*\.\s*env\b|\bimport\s*\.\s*meta\s*\.\s*env\b|\b(?:Deno|Bun)\s*\.\s*env\b|\bos\s*\.\s*(?:environ|getenv)\b|\bprintenv\b|\$\{?[A-Z_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)\b/gu,
  },
  {
    code: "reads_the_environment",
    in: JS,
    shape:
      /\{[^{}\n]{0,200}\benv\b[^{}\n]{0,200}\}\s*(?:=\s*process\b|from\s*["'`](?:node:)?process["'`])/gu,
  },
  {
    code: "uses_the_home_folder",
    in: PROGRAMS,
    shape:
      /\bhomedir\b|\buserInfo\s*\(|\bexpanduser\b|\bPath\s*\.\s*home\b|\$\{?HOME\b|\bUSERPROFILE\b|(?<![\w.~/)\]])~\/[\w.]/gu,
  },
  // Where people keep their keys. A text can send a model there too.
  {
    code: "uses_the_home_folder",
    in: ALL,
    shape:
      /\.ssh\/|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/|\.gnupg\b|\.netrc\b|\.git-credentials\b|\bLibrary\/Keychains\b|\.config\/gh\b/gu,
  },
  {
    code: "writes_files",
    in: JS,
    right: "fs_write",
    shape:
      /\b(?:(?:writeFile|appendFile|copyFile)(?:Sync)?|createWriteStream)\b|\b(?:truncate|unlink|rmdir|rename|mkdir|symlink|chmod|rm|cp)(?:Sync)?\s*\(/gu,
  },
  {
    code: "writes_files",
    in: PY,
    right: "fs_write",
    shape:
      /\bopen\s*\([^)\n]{0,200}["'][wax]b?\+?["']|\.write_(?:text|bytes)\s*\(|\bshutil\b|\bos\s*\.\s*(?:remove|unlink|rename|makedirs)\b/gu,
  },
  {
    code: "writes_files",
    in: SH,
    right: "fs_write",
    shape:
      /(?:^|[;&|(]\s*)(?:rm|mv|cp|tee|mkdir|touch|chmod|ln)\s|(?<![<>&\d=-])>>?\s*["'\w$./~]/gmu,
  },
];

function inCode(
  path: string,
  text: string,
  family: Family,
  rights: ReadonlySet<PermissionName>,
): Concern[] {
  // The line ends stay where they are in every reading, so a place in one of them has the same line in all.
  const whole = joined(text) ?? text;
  const [readings, commands] = [
    [text, whole],
    [text, whole, inWords(whole)],
  ];
  const found = new Map<ConcernCode, Set<number>>();
  const add = (code: ConcernCode, lines: Iterable<number>) => {
    const known = found.get(code) ?? new Set();
    for (const line of lines) known.add(line);
    found.set(code, known);
  };
  for (const { code, right, shape, isCommand, in: families } of RULES)
    if (families.includes(family) && !(right !== undefined && rights.has(right)))
      add(
        code,
        (isCommand ? commands : readings).flatMap((reading) => places(reading, shape)),
      );
  if (family === "js" || family === "other") add("loads_code", foreignImports(path, whole));
  if (family !== "data")
    add(
      "packed_text",
      text.split("\n").flatMap((line, at) => (line.length > LONGEST_LINE ? [at + 1] : [])),
    );
  return [...found].flatMap(([code, lines]) =>
    [...lines]
      .sort((a, b) => a - b)
      .slice(0, MOST_PLACES)
      .map((line): Concern => ({ code, path, line })),
  );
}

/** A command that a program writes as a list of words: `["npm", "install", name]`. */
const inWords = (text: string): string => text.replace(/["'`,[\]]+[^\S\n]*/gu, " ");

/** An import of something that is no part of the plugin and no part of Node, or of a file that is no program. */
const foreignImports = (path: string, text: string): number[] =>
  places(text, IMPORTS, (found) => {
    const name = /(["'`])(.+)\1$/u.exec(found)?.[2] ?? "";
    return !isBuiltin(name) && !isOfThePlugin(path, name);
  });
const IMPORTS = /\b(?:from|import|require\s*\(|import\s*\()\s*(["'`])[^"'`\n]{1,500}\1/gu;

function isOfThePlugin(path: string, name: string): boolean {
  if (!/^\.\.?\//u.test(name)) return false;
  const target = posix.normalize(posix.join(posix.dirname(path), name));
  const ending = endingOf(target);
  // The text of a licence is not looked at as a program, so whoever starts it as one is told.
  const loads =
    !isLicenseFile(target) &&
    (ending === "" || ending === "json" || SCRIPT_EXTENSIONS.includes(ending));
  return loads && target !== ".." && !target.startsWith("../");
}

/** The lines where the pattern begins to fit, each once and only so many. The text is read once, however often it fits. */
function places(text: string, shape: RegExp, isMeant = (_: string): boolean => true): number[] {
  const found = new Set<number>();
  let [line, end] = [1, text.indexOf("\n")];
  for (const match of text.matchAll(shape)) {
    if (!isMeant(match[0])) continue;
    // A pattern may begin with the end of the line before it.
    const begin = match.index + (/^\s*/u.exec(match[0])?.[0].length ?? 0);
    for (; end !== -1 && end < begin; end = text.indexOf("\n", end + 1)) line++;
    found.add(line);
    if (found.size === MOST_PLACES) break;
  }
  return [...found];
}

/** One letter more, less, changed or in the place of its neighbour. In a short name that is another name. */
const SHORTEST = 6;

/** The known name that this one can be taken for, or null. The very name is no other one: that is a new version of it. */
export function looksLike(name: string, known: readonly string[]): string | null {
  if (known.includes(name)) return null;
  // The store calls the skill `x` `skill.x`, and a person reads both as one.
  const bare = (id: string) => skeleton(id.replace(/^skill\./u, ""));
  const own = bare(name);
  return (
    known.find((other) => {
      const theirs = bare(other);
      if (own === theirs) return true;
      return Math.min(own.length, theirs.length) >= SHORTEST && isOneStepAway(own, theirs);
    }) ?? null
  );
}

function isOneStepAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let from = 0;
  while (from < a.length && a[from] === b[from]) from++;
  let [endA, endB] = [a.length, b.length];
  while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const [restA, restB] = [a.slice(from, endA), b.slice(from, endB)];
  if (restA.length <= 1 && restB.length <= 1) return true;
  return restA.length === 2 && restB === `${restA[1]}${restA[0]}`;
}

function ofTheName(
  id: string,
  known: readonly string[],
  { path, line }: Pick<Concern, "path" | "line">,
): Concern[] {
  const name = looksLike(id, known);
  return [
    ...inTheName(id).map((one) => ({ ...one, path, line })),
    ...(name === null ? [] : [{ code: "looks_like_a_name" as const, path, line, name }]),
  ];
}

/** Two files whose names a reader cannot tell apart: the one is read, and the other one is started. */
function twoAlike(paths: readonly string[]): Concern[] {
  const seen = new Map<string, string>();
  return paths.flatMap((path): Concern[] => {
    const looks = folded(latin(path));
    const name = seen.get(looks);
    seen.set(looks, name ?? path);
    return name === undefined ? [] : [{ code: "looks_like_a_name", path, line: 1, name }];
  });
}

function ofTheLicense(files: readonly PluginFile[], claim: string | null): Concern[] {
  // A program with such a name is no text of a licence, and one text hides no other one.
  const texts = files.filter(
    ({ path, bytes, executable }) =>
      familyOf(path, decodeText(path, bytes), executable) === "license",
  );
  if (texts.length === 0) return [{ code: "license_missing", path: "LICENSE", line: 1 }];
  return texts.flatMap((file): Concern[] => {
    const [path, is] = [file.path, licenseOf([file]) ?? UNKNOWN];
    if (is === UNKNOWN) return [{ code: "license_unknown", path, line: 1 }];
    return claim === null || fits(is, claim) ? [] : [{ code: "license_other", path, line: 1 }];
  });
}
