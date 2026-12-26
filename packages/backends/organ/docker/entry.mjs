// The part of the Docker backend that decides. One request becomes the argv of `docker run`, or it is refused with a code.
// It reads no file and starts nothing: the host passes the real paths, and this part checks them. The kit runs this same
// file in its own folder, so whatever it refuses here, the host refuses too.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The members of a request. Any other member is refused, so nothing can ask for a mount or a flag that is not here. */
const FIELDS = [
  "name",
  "image",
  "command",
  "minutes",
  "workspace",
  "workspace_real",
  "project",
  "home",
  "sockets",
  "access",
  "folder",
  "network",
  "user",
  "memory_mb",
  "cpus",
  "pids",
  "privileged",
  "capabilities",
  "devices",
];

/** Where the Docker socket lives on the usual systems. The host may name more. */
const SOCKETS = ["/var/run/docker.sock", "/run/docker.sock"];
/** Folders under the home folder that hold keys or settings of the person. A workspace never lies in one of them. */
const SECRET_HOME_FOLDERS = [".ssh", ".gnupg", ".aws", ".docker", ".kube", "Library"];
const MOST_WORDS = 32;
const MOST_WORD_BYTES = 4096;
/** An image is named by its digest: a name with a tag may be another program tomorrow. */
const IMAGE = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[0-9a-f]{64}$/u;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/u;

/** The refusal code of a text that a reader does not see, or null. Tab, line feed and carriage return are allowed. */
function unseenIn(text) {
  // The sign that joins several emoji into one, such as a family, is a sign that a reader sees, so it is let through.
  const joined = text.replaceAll(
    /(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)\u200d(?=\p{Extended_Pictographic})/gu,
    "",
  );
  for (const char of joined) {
    const code = char.codePointAt(0);
    if (code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d))
      return "ERR_CONTROL";
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e))
      return "ERR_HIDDEN_CHARACTER";
    if ((code >= 0x2060 && code <= 0x2069) || code === 0xfeff) return "ERR_HIDDEN_CHARACTER";
  }
  return null;
}

/** True when `folder` is `path` itself or a folder above it. */
function holds(folder, path) {
  return path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
}

function absolute(path) {
  return typeof path === "string" && path.startsWith("/") && !/[\0\n\r]/u.test(path);
}

/** A folder that the mount option can carry: a comma or an equal sign would change what the option means. */
function mountable(path) {
  return absolute(path) && !/[,=]/u.test(path);
}

function checkFields(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  if (Object.keys(input).some((key) => !FIELDS.includes(key))) throw refuse("ERR_FIELD");
}

/** The place of the workspace: only the folder of the project, never a link out, never home, never the socket. */
function checkWorkspace(input) {
  const { workspace, workspace_real: real, project, home } = input;
  if (!absolute(workspace) || !absolute(real) || !absolute(project) || !absolute(home))
    throw refuse("ERR_MOUNT_PATH");
  if (!mountable(real)) throw refuse("ERR_MOUNT_PATH");
  if (workspace !== real) throw refuse("ERR_MOUNT_LINK");
  if (real === "/") throw refuse("ERR_MOUNT_ROOT");
  if (holds(real, home)) throw refuse("ERR_MOUNT_HOME");
  const sockets = [...SOCKETS, ...(input.sockets ?? [])];
  if (sockets.some((socket) => holds(real, socket))) throw refuse("ERR_MOUNT_SOCKET");
  if (SECRET_HOME_FOLDERS.some((name) => holds(`${home}/${name}`, real)))
    throw refuse("ERR_MOUNT_SECRET");
  if (!holds(project, real)) throw refuse("ERR_MOUNT_OUTSIDE");
}

function checkFolder(folder) {
  if (folder === undefined || folder === ".") return ".";
  const parts = typeof folder === "string" ? folder.split("/") : [];
  const bad =
    typeof folder !== "string" ||
    folder.startsWith("/") ||
    folder.includes(",") ||
    folder.includes("\0") ||
    parts.some((part) => part === "" || part === "..");
  if (bad) throw refuse("ERR_FOLDER");
  return folder;
}

function checkCommand(command) {
  if (!Array.isArray(command) || command.length === 0 || command.length > MOST_WORDS)
    throw refuse("ERR_COMMAND");
  for (const word of command) {
    if (typeof word !== "string" || word === "" || Buffer.byteLength(word) > MOST_WORD_BYTES)
      throw refuse("ERR_COMMAND");
    const unseen = unseenIn(word);
    if (unseen !== null) throw refuse(unseen);
  }
  // The first word is the program. A word that starts with a dash would be read as an option of `docker run`.
  if (command[0].startsWith("-")) throw refuse("ERR_COMMAND");
  return command;
}

function checkUser(user) {
  if (user === "root") throw refuse("ERR_USER_ROOT");
  const parts = typeof user === "string" ? user.split(":") : [];
  if (parts.some((part) => /^\d+$/u.test(part) && Number(part) === 0))
    throw refuse("ERR_USER_ROOT");
  if (!/^\d{1,10}:\d{1,10}$/u.test(String(user))) throw refuse("ERR_USER");
  return user;
}

function whole(value, least, most, fallback) {
  const given = value === undefined ? fallback : value;
  if (!Number.isInteger(given) || given < least || given > most) throw refuse("ERR_LIMIT");
  return given;
}

/** The answer: the argv that runs one program in a container with no network, no root and every limit, and the way to end it. */
export async function run(input) {
  checkFields(input);
  if (typeof input.name !== "string" || !NAME.test(input.name)) throw refuse("ERR_NAME");
  if (typeof input.image !== "string") throw refuse("ERR_IMAGE");
  if (input.image.split("/").includes("..")) throw refuse("ERR_PATH_TRAVERSAL");
  if (!IMAGE.test(input.image)) throw refuse("ERR_IMAGE");
  const command = checkCommand(input.command);
  const { minutes } = input;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw refuse("ERR_TIME");
  checkWorkspace(input);
  const access = input.access ?? "read";
  if (access !== "read" && access !== "write") throw refuse("ERR_ACCESS");
  const folder = checkFolder(input.folder);
  if (input.network !== undefined && input.network !== "none") {
    throw refuse(input.network === "host" ? "ERR_NETWORK_HOST" : "ERR_NETWORK");
  }
  if (input.privileged !== undefined && input.privileged !== false) throw refuse("ERR_PRIVILEGED");
  if (
    input.capabilities !== undefined &&
    !(Array.isArray(input.capabilities) && input.capabilities.length === 0)
  )
    throw refuse("ERR_CAPABILITY");
  if (input.devices !== undefined && !(Array.isArray(input.devices) && input.devices.length === 0))
    throw refuse("ERR_DEVICE");
  const user = checkUser(input.user ?? "65534:65534");
  const memory = whole(input.memory_mb, 16, 8192, 1024);
  const pids = whole(input.pids, 16, 512, 128);
  const cpus = input.cpus ?? 1;
  if (typeof cpus !== "number" || !(cpus >= 0.1 && cpus <= 4)) throw refuse("ERR_LIMIT");
  const mount = `type=bind,source=${input.workspace_real},target=/work${access === "read" ? ",readonly" : ""}`;
  const argv = [
    "docker",
    "run",
    "--rm",
    "--init",
    "--name",
    input.name,
    "--label",
    "harness.owner=harness",
    "--network=none",
    "--user",
    user,
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    `--memory=${memory}m`,
    `--memory-swap=${memory}m`,
    `--cpus=${cpus}`,
    `--pids-limit=${pids}`,
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m",
    "--stop-timeout=5",
    "--mount",
    mount,
    "--workdir",
    folder === "." ? "/work" : `/work/${folder}`,
    input.image,
    ...command,
  ];
  return {
    argv,
    teardown: ["docker", "rm", "-f", input.name],
    timeout_ms: minutes * 60_000,
  };
}
