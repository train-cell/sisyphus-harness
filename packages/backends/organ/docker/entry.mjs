// The part of the Docker backend that decides. One command for a stored place becomes the words after `docker`, or it is refused with a code.
// It reads no file and starts nothing. What really runs is the same decision in the kernel (`crates/harness-trust/src/sandbox/container.rs`):
// both have to pass the cases of `evals/contracts/places/`, and the kit runs this file in a folder of its own.
const refuse = (code) => Object.assign(new Error(code), { code });

/** The members of a request. `mounts` has first the project and then each place in it that stays closed or as it is. */
const FIELDS = ["place", "argv", "folder", "name", "home", "user", "project", "mounts"];
const MOST_WORDS = 32;
const LONGEST_WORD = 4096;
const LONGEST = 16 * 1024;
const PATH = /^(\/(\.*[^./\\\p{Cc}][^/\\\p{Cc}]*|\.{3,255}))+$/u;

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

/** What the owner stores as a container (`schemas/place.schema.json`). Any other member is refused, so nothing can ask for a mount. */
const PLACE = {
  kind: oneOf(["container"]),
  name: text(/^[a-z0-9]+(-[a-z0-9]+)*$/u, 1, 32),
  // By its digest: a name with a tag may be another program tomorrow.
  image: text(/^[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$/u, 73, 200),
  access: oneOf(["read", "write"]),
  memory_mb: number(16, 8192, true),
  cpus: number(0.1, 4, false),
  pids: number(16, 512, true),
  minutes: number(1, 60, true),
};
const OPTIONAL = { program: text(PATH, 2, 1024), socket: text(PATH, 2, 1024) };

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
  if (place.image.split("/").some((part) => part === "" || part === ".."))
    throw refuse("ERR_IMAGE");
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
  // A dash would begin an option of another program, and `env` would take a word with an equal sign for a variable.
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

/** The kernel names its containers so that nobody else has the name, and removes only what has the label of its own home. */
function checkNames({ name, home, user }) {
  if (!/^harness-[0-9a-f]{32}$/u.test(String(name)) || !/^[0-9a-f]{16}$/u.test(String(home)))
    throw refuse("ERR_NAME");
  if (user === "root") throw refuse("ERR_USER_ROOT");
  if (!/^\d{1,10}:\d{1,10}$/u.test(String(user))) throw refuse("ERR_USER");
  if (user.split(":").some((part) => Number(part) === 0)) throw refuse("ERR_USER_ROOT");
}

/** A path as the option `--mount` carries it. Its parts stand between commas, so a comma would begin another part. */
function mountable(path) {
  if (typeof path !== "string" || !path.startsWith("/") || /[,="\p{Cc}]/u.test(path))
    throw refuse("ERR_MOUNT_PATH");
  return path;
}

const HOW = {
  read: (source, target) => `type=bind,source=${source},target=${target},readonly`,
  write: (source, target) => `type=bind,source=${source},target=${target}`,
  empty_file: (_, target) => `type=bind,source=/dev/null,target=${target},readonly`,
  empty_folder: (_, target) =>
    `type=tmpfs,target=${target},tmpfs-size=4096,tmpfs-mode=0500,readonly`,
  // Each place in it that is open comes after it by its own name.
  listed: (_, target) => `type=tmpfs,target=${target},tmpfs-size=65536,tmpfs-mode=0555,readonly`,
};

function mountsOf(project, mounts) {
  const [first, ...closed] = Array.isArray(mounts) ? mounts : [];
  if (first?.at !== "") throw refuse("ERR_MOUNT_PATH");
  const words = (source, target, how) => {
    if (!Object.hasOwn(HOW, how)) throw refuse("ERR_MOUNT_PATH");
    return ["--mount", HOW[how](source, target)];
  };
  return [
    ...words(project, "/work", first.how),
    ...closed.flatMap(({ at, how }) => {
      const parts = typeof at === "string" ? at.split("/") : [""];
      if (parts.some((part) => part === "" || part === "." || part === ".."))
        throw refuse("ERR_MOUNT_PATH");
      mountable(`/${at}`);
      return words(`${project}/${at}`, `/work/${at}`, how);
    }),
  ];
}

/** The answer: the words that run one program in a container with no network, no root and every limit, and those that remove it. */
export async function run(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw refuse("ERR_SHAPE");
  if (Object.keys(input).some((key) => !FIELDS.includes(key))) throw refuse("ERR_FIELD");
  const { place, argv, folder, name, home, user, mounts } = input;
  checkPlace(place);
  checkArgv(argv);
  checkFolder(folder);
  checkNames(input);
  const project = mountable(input.project);
  if (project === "/") throw refuse("ERR_MOUNT_ROOT");
  const [program, ...rest] = argv;
  return {
    argv: [
      "run",
      "--rm",
      "--init",
      "--pull=never",
      "--log-driver=none",
      "--name",
      name,
      "--label",
      `harness.home=${home}`,
      "--network=none",
      "--user",
      user,
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      `--memory=${place.memory_mb}m`,
      `--memory-swap=${place.memory_mb}m`,
      `--cpus=${place.cpus}`,
      `--pids-limit=${place.pids}`,
      "--ulimit=core=0",
      "--ulimit=nofile=4096:4096",
      "--ulimit=fsize=4294967296:4294967296",
      "--no-healthcheck",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=64m",
      "--stop-timeout=5",
      ...mountsOf(project, mounts),
      "--workdir",
      folder === "." ? "/work" : `/work/${folder}`,
      "--entrypoint",
      program,
      place.image,
      ...rest,
    ],
    teardown: ["rm", "--force", "--volumes", name],
    timeout_ms: place.minutes * 60_000,
  };
}
