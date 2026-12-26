// The part of the SSH backend that decides. One command for a stored place becomes the words after `ssh`, or it is refused with a code. It
// reads no file, starts nothing and never looks at the keys of the person. What really runs is the same decision in the kernel
// (`crates/harness-trust/src/place/remote.rs`): both have to pass the cases of `evals/contracts/places/`, and the kit runs this file in a
// folder of its own.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The members of a request. `way` is the program between `ssh` and the relay of the kernel, and `sign` a random word for this command. */
const FIELDS = ["place", "argv", "folder", "seconds", "sign", "values", "way"];
/** Members that some other tool may ask for, each with its own refusal, so that the answer says exactly what was asked. */
const REFUSED_MEMBERS = {
  password: "ERR_PASSWORD",
  agent: "ERR_AGENT",
  forward: "ERR_FORWARDING",
  forward_ports: "ERR_FORWARDING",
  proxy_command: "ERR_PROXY",
};
const MOST_WORDS = 32;
const LONGEST_WORD = 4096;
const LONGEST = 16 * 1024;
const PLACE_PATH = /^(\/(\.*[^./\\\p{Cc}][^/\\\p{Cc}]*|\.{3,255}))+$/u;

const text = (pattern, least, most) => (value) => {
  if (typeof value !== "string") throw refuse("ERR_SCHEMA_TYPE");
  const { length } = [...value];
  if (length < least || length > most) throw refuse("ERR_SCHEMA_LENGTH");
  if (!pattern.test(value)) throw refuse("ERR_SCHEMA_PATTERN");
};
const number = (least, most, isWhole) => (value) => {
  if (typeof value !== "number" || (isWhole && !Number.isInteger(value)))
    throw refuse("ERR_SCHEMA_TYPE");
  if (value < least || value > most) throw refuse("ERR_SCHEMA_RANGE");
};
const oneOf = (values) => (value) => {
  if (!values.includes(value)) throw refuse("ERR_SCHEMA_ENUM");
};

const list = (check, most) => (value) => {
  if (!Array.isArray(value)) throw refuse("ERR_SCHEMA_TYPE");
  if (value.length > most) throw refuse("ERR_SCHEMA_LENGTH");
  if (new Set(value).size !== value.length) throw refuse("ERR_SCHEMA_UNIQUE");
  value.forEach(check);
};

/** What the owner stores as a remote place (`schemas/place.schema.json`). Any other member is refused, also a key or an agent. */
const PLACE = {
  kind: oneOf(["remote"]),
  name: text(/^[a-z0-9]+(-[a-z0-9]+)*$/u, 1, 32),
  host: text(/^[A-Za-z0-9][A-Za-z0-9.-]*$/u, 1, 253),
  port: number(1, 65535, true),
  user: text(/^[a-z_][a-z0-9_-]*$/u, 1, 32),
  folder: text(PLACE_PATH, 2, 1024),
  host_key: text(
    /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521) [A-Za-z0-9+/]+={0,2}$/u,
    50,
    1024,
  ),
  minutes: number(1, 60, true),
  env: list(text(/^[A-Z_][A-Z0-9_]*$/u, 1, 64), 16),
};
const OPTIONAL = {
  is_nearby: (value) => {
    if (typeof value !== "boolean") throw refuse("ERR_SCHEMA_TYPE");
  },
};
/** The variables that may go along. None names a place of this computer, a program or a secret. */
const TRAVELS = /^(LANG|LANGUAGE|TZ|TERM|COLORTERM|NO_COLOR|FORCE_COLOR|CLICOLOR|CI|LC_.*)$/u;
/** A home as a whole, or a folder of homes, by the names that systems give them. */
const HOMES = /^\/((private\/)?(var\/)?root|((usr|export|var)\/home|home|users)(\/[^/]+)?)$/iu;

/** A public key says its own kind in its first bytes, and says how long each part of it is. */
function isKey(line) {
  const [kind, body] = line.split(" ");
  const bytes = Buffer.from(body, "base64");
  if (bytes.toString("base64") !== body) return false;
  const parts = [];
  for (let at = 0; at < bytes.length; ) {
    if (at + 4 > bytes.length) return false;
    const end = at + 4 + bytes.readUInt32BE(at);
    if (end > bytes.length) return false;
    parts.push(bytes.subarray(at + 4, end));
    at = end;
  }
  return parts.length >= 2 && parts[0].toString("latin1") === kind;
}

function checkPlace(place) {
  if (typeof place !== "object" || place === null || Array.isArray(place))
    throw refuse("ERR_SHAPE");
  const all = { ...PLACE, ...OPTIONAL };
  if (Object.keys(place).some((key) => !Object.hasOwn(all, key)))
    throw refuse("ERR_SCHEMA_UNKNOWN_FIELD");
  for (const [key, check] of Object.entries(all)) {
    if (Object.hasOwn(place, key)) check(place[key]);
    else if (Object.hasOwn(PLACE, key)) throw refuse("ERR_SCHEMA_REQUIRED");
  }
  if (place.user === "root") throw refuse("ERR_USER_ROOT");
  if (HOMES.test(place.folder)) throw refuse("ERR_REMOTE_PATH");
  if (!isKey(place.host_key)) throw refuse("ERR_HOST_KEY");
  if (place.env.some((name) => !TRAVELS.test(name))) throw refuse("ERR_ENV");
}

/** The refusal code of a text that a reader does not see, or null. Tab, line feed and carriage return are allowed. */
function unseenIn(word) {
  // The sign that joins two pictures into one, such as a family, is a sign that a reader sees, so it is let through.
  const picture = "[\\u2600-\\u27bf\\u2b00-\\u2bff\\ufe0f\\u{1f000}-\\u{1faff}]";
  const joined = word.replaceAll(new RegExp(`(?<=${picture})\\u200d(?=${picture})`, "gu"), "");
  for (const char of joined) {
    const code = char.codePointAt(0);
    if (code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d))
      return "ERR_CONTROL";
    const isUnseen =
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x2069) ||
      code === 0xfeff;
    if (isUnseen) return "ERR_HIDDEN_CHARACTER";
  }
  return null;
}

function checkArgv(argv) {
  if (!Array.isArray(argv) || argv.some((word) => typeof word !== "string"))
    throw refuse("ERR_COMMAND");
  const [program] = argv;
  // `env` would take a dash for an option and a word with an equal sign for a variable.
  if (!program || program.startsWith("-") || program.includes("=")) throw refuse("ERR_COMMAND");
  const sizes = argv.map((word) => Buffer.byteLength(word));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (argv.length > MOST_WORDS || sizes.some((size) => size > LONGEST_WORD) || total > LONGEST)
    throw refuse("ERR_COMMAND");
  for (const word of argv) {
    const code = unseenIn(word);
    if (code !== null) throw refuse(code);
  }
}

function checkFolder(folder) {
  if (typeof folder !== "string") throw refuse("ERR_FOLDER");
  if (folder === ".") return;
  const isBad =
    folder.startsWith("~") ||
    /\p{Cc}/u.test(folder) ||
    folder.split("/").some((part) => part === "" || part === "." || part === "..");
  if (isBad) throw refuse("ERR_FOLDER");
}

/** One word for a shell. Nothing in it is read as anything else. */
const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;

/** The text with every sign that some shell reads in its own way as a number for `printf %b`. */
function plain(all) {
  let found = "";
  for (const byte of Buffer.from(all)) {
    const isPlain = byte >= 0x20 && byte <= 0x7e && !"'\\!".includes(String.fromCharCode(byte));
    found += isPlain ? String.fromCharCode(byte) : `\\0${byte.toString(8).padStart(3, "0")}`;
  }
  return found;
}

/**
 * Runs in the `/bin/sh` of the other computer. The command begins only after a line has come back for the sign, and it ends when the input
 * closes: when `ssh` ends, the kernel dies or this computer is gone. A program that leaves the group is not found again.
 */
const OTHER_SIDE = `
cd -- "$1" || exit 97
sign=$2 seconds=$3
shift 3
exec 3<&0 </dev/null
if command -v setsid >/dev/null 2>&1; then
  apart=setsid
else
  apart=
  set -m
  case $- in
    *m*) ;;
    *) echo "no group of processes can be made here: setsid is missing" >&2; exit 98 ;;
  esac
fi
echo "$sign begin" >&2
IFS= read -r word <&3 || exit 96
$apart env -i "HOME=$HOME" "$@" 3<&- &
job=$!
exec 4>&2 2>/dev/null
$apart sh -c 'sleep "$1"; kill -TERM "-$2"; sleep 5; kill -KILL "-$2"' sh "$seconds" "$job" >/dev/null 3<&- 4>&- &
clock=$!
$apart sh -c 'read -r word <&3; kill -TERM "-$1"; sleep 5; kill -KILL "-$1"; kill -KILL "-$2"' sh "$job" "$clock" >/dev/null 4>&- &
watcher=$!
exec 3<&-
wait "$job"
code=$?
kill -KILL "-$job"
for own in "$watcher" "$clock"; do kill -KILL "-$own" || kill -KILL "$own"; done
echo "
$word end $code" >&4
exit "$code"
`;
/** The other side gives up by itself so long after the time of the command. */
const LATER = 30;

function otherSide({ place, argv, folder, seconds, sign, values }) {
  if (!/^[A-Za-z0-9]{32}$/u.test(String(sign))) throw refuse("ERR_SIGN");
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > place.minutes * 60)
    throw refuse("ERR_TIME");
  const words = [
    folder === "." ? place.folder : `${place.folder}/${folder}`,
    sign,
    String(seconds + LATER),
    "PATH=/usr/bin:/bin:/usr/local/bin",
    ...place.env
      .filter((name) => Object.hasOwn(values, name))
      .map((name) => `${name}=${values[name]}`),
    ...argv,
  ];
  const script = plain(`set -- ${words.map(quoted).join(" ")}${OTHER_SIDE}`);
  if (script.length > 100 * 1024) throw refuse("ERR_COMMAND");
  // The shell of the user there can be any one, so it finds only words that all of them read in the same way.
  return `exec /bin/sh -c 'eval "$(printf %b "$1")"' sh '${script}'`;
}

/** The answer: the words that reach one computer with one key, and run one command there. */
export async function run(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  for (const key of Object.keys(input)) {
    if (Object.hasOwn(REFUSED_MEMBERS, key)) throw refuse(REFUSED_MEMBERS[key]);
    if (!FIELDS.includes(key)) throw refuse("ERR_FIELD");
  }
  const { place, argv, folder, way } = input;
  checkPlace(place);
  checkArgv(argv);
  checkFolder(folder);
  const there = otherSide(input);
  const settings = [
    "BatchMode=yes",
    "StrictHostKeyChecking=yes",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ssh puts its own HOME in here
    "UserKnownHostsFile=${HOME}/known_hosts",
    "GlobalKnownHostsFile=/dev/null",
    `HostKeyAlias=${place.name}`,
    "UpdateHostKeys=no",
    "VerifyHostKeyDNS=no",
    "CanonicalizeHostname=no",
    "IdentitiesOnly=yes",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ssh puts its own HOME in here
    "IdentityFile=${HOME}/key",
    "IdentityAgent=none",
    "AddKeysToAgent=no",
    "PreferredAuthentications=publickey",
    "PasswordAuthentication=no",
    "KbdInteractiveAuthentication=no",
    "GSSAPIAuthentication=no",
    "HostbasedAuthentication=no",
    "ForwardAgent=no",
    "ForwardX11=no",
    "ClearAllForwardings=yes",
    "Tunnel=no",
    "ControlMaster=no",
    "ControlPath=none",
    "PermitLocalCommand=no",
    "ConnectTimeout=10",
    "ConnectionAttempts=1",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=3",
    "LogLevel=ERROR",
    `ProxyCommand=${way.map(quoted).join(" ").replaceAll("%", "%%")}`,
  ];
  return {
    argv: [
      "-F",
      "/dev/null",
      "-T",
      ...settings.flatMap((setting) => ["-o", setting]),
      "-p",
      String(place.port),
      "-l",
      place.user,
      "--",
      place.host,
      there,
    ],
    timeout_ms: place.minutes * 60_000,
  };
}
