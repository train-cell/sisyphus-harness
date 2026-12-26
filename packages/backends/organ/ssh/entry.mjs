// The part of the SSH backend that decides. One request becomes the argv of `ssh`, or it is refused with a code. It reads no file,
// starts nothing and never looks at the keys of the person: the host passes its own settings file, its own known hosts and its own
// key, and this part checks that they are not the keys of the person. The kit runs this same file in its own folder.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The members of a request. Anything else is refused, so nothing can ask for a socket, a key of the person or a shell text. */
const FIELDS = [
  "host",
  "port",
  "user",
  "identity",
  "known_hosts",
  "config",
  "home",
  "remote_root",
  "folder",
  "command",
  "env",
  "minutes",
];
/** Members that some other tool may ask for, each with its own refusal, so that the answer says exactly what was asked. */
const REFUSED_MEMBERS = {
  password: "ERR_PASSWORD",
  agent: "ERR_AGENT",
  forward: "ERR_FORWARDING",
  forward_ports: "ERR_FORWARDING",
  proxy: "ERR_PROXY",
  proxy_command: "ERR_PROXY",
};
/** The only variables that the remote command gets. Nothing else of this computer goes to the other side. */
const ENV_LIST = ["LANG", "LC_ALL", "TERM"];
/** The folder of keys and settings of the person, which this part never hands to `ssh`. */
const PERSONAL = [".ssh", ".gnupg", ".aws", ".docker", ".kube"];
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/u;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/u;
const MOST_WORDS = 32;
const MOST_WORD_BYTES = 4096;
/** The remote command runs with this path, which the harness sets and the person does not. */
const REMOTE_PATH = "/usr/bin:/bin:/usr/local/bin";

/** True when `folder` is `path` itself or a folder above it. */
function holds(folder, path) {
  return path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
}

function absolute(path) {
  return typeof path === "string" && path.startsWith("/") && !/[\0\n\r]/u.test(path);
}

/** The refusal code of a text that a reader does not see, or null. Tab, line feed and carriage return are allowed. */
function unseenIn(text) {
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d))
      return "ERR_CONTROL";
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e))
      return "ERR_HIDDEN_CHARACTER";
    if ((code >= 0x2060 && code <= 0x2069) || code === 0xfeff) return "ERR_HIDDEN_CHARACTER";
  }
  return null;
}

/** One word for a shell on the other side: in single quotes, with a quote inside it written as the usual break. */
function quote(word) {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

function checkFields(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  for (const key of Object.keys(input)) {
    if (key in REFUSED_MEMBERS) throw refuse(REFUSED_MEMBERS[key]);
    if (!FIELDS.includes(key)) throw refuse("ERR_FIELD");
  }
}

function checkHost(host) {
  if (typeof host !== "string" || !HOST.test(host)) throw refuse("ERR_HOST");
  return host;
}

function checkPort(port) {
  const value = port ?? 22;
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw refuse("ERR_PORT");
  return value;
}

function checkUser(user) {
  if (user === "root") throw refuse("ERR_USER_ROOT");
  if (typeof user !== "string" || !USER.test(user)) throw refuse("ERR_USER");
  return user;
}

/** A file of the harness: absolute, and never one of the keys or settings of the person. */
function ownFile(path, code, home) {
  if (!absolute(path)) throw refuse(code);
  if (PERSONAL.some((name) => holds(`${home}/${name}`, path))) throw refuse(`${code}_HOME`);
  return path;
}

function checkRemoteFolder(root, folder) {
  if (!absolute(root) || root.includes("~")) throw refuse("ERR_REMOTE_PATH");
  if (folder === undefined || folder === ".") return root;
  const parts = typeof folder === "string" ? folder.split("/") : [];
  const bad =
    typeof folder !== "string" ||
    folder.startsWith("/") ||
    folder.startsWith("~") ||
    folder.includes("\0") ||
    parts.some((part) => part === "" || part === ".." || part === ".");
  if (bad) throw refuse("ERR_REMOTE_PATH");
  return `${root.replace(/\/$/u, "")}/${folder}`;
}

function checkCommand(command) {
  if (!Array.isArray(command) || command.length === 0 || command.length > MOST_WORDS)
    throw refuse("ERR_COMMAND");
  for (const word of command) {
    if (typeof word !== "string" || word === "" || Buffer.byteLength(word) > MOST_WORD_BYTES)
      throw refuse("ERR_COMMAND");
    if (/[\0\n\r]/u.test(word)) throw refuse("ERR_COMMAND");
    const unseen = unseenIn(word);
    if (unseen !== null) throw refuse(unseen);
  }
  // The first word is the program. A dash would be read as an option of the program that starts.
  if (command[0].startsWith("-")) throw refuse("ERR_COMMAND");
  return command;
}

function checkEnv(env) {
  if (env === undefined) return [];
  if (typeof env !== "object" || env === null || Array.isArray(env)) throw refuse("ERR_ENV");
  return Object.entries(env).map(([name, value]) => {
    if (!ENV_LIST.includes(name) || typeof value !== "string" || /[\0\n\r]/u.test(value))
      throw refuse("ERR_ENV");
    return `${name}=${quote(value)}`;
  });
}

/** The answer: the argv of `ssh` with the settings of the harness, and the one command the other side runs in its workspace. */
export async function run(input) {
  checkFields(input);
  const host = checkHost(input.host);
  const port = checkPort(input.port);
  const user = checkUser(input.user);
  if (input.home === undefined || !absolute(input.home)) throw refuse("ERR_SHAPE");
  if (input.identity === undefined) throw refuse("ERR_IDENTITY");
  const identity = ownFile(input.identity, "ERR_IDENTITY", input.home);
  if (input.known_hosts === undefined) throw refuse("ERR_HOST_KEY_UNKNOWN");
  const knownHosts = ownFile(input.known_hosts, "ERR_KNOWN_HOSTS", input.home);
  if (input.config === undefined) throw refuse("ERR_CONFIG");
  const config = ownFile(input.config, "ERR_CONFIG", input.home);
  const folder = checkRemoteFolder(input.remote_root, input.folder);
  const command = checkCommand(input.command);
  const env = checkEnv(input.env);
  const minutes = input.minutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw refuse("ERR_TIME");
  const remote = [
    `cd ${quote(folder)} && exec env -i PATH=${quote(REMOTE_PATH)}`,
    ...env,
    ...command.map(quote),
  ].join(" ");
  const argv = [
    "ssh",
    "-F",
    config,
    // A terminal on the other side: when this client ends, the other side hangs up and ends what it started.
    "-tt",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${knownHosts}`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    `IdentityFile=${identity}`,
    "-o",
    "IdentityAgent=none",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "PasswordAuthentication=no",
    "-o",
    "KbdInteractiveAuthentication=no",
    "-o",
    "ConnectTimeout=10",
    "-p",
    String(port),
    "-l",
    user,
    host,
    remote,
  ];
  return { argv, timeout_ms: minutes * 60_000 };
}
