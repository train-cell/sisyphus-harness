/** `places add`, `places list` and `places remove`: the containers and the other computers in which a command may run (plan H9, D71). */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DOCKER_FLAG, type Place, SSH_FLAG } from "@harness/backends";
import { BRAND, type KernelClient, KernelError } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { type Given, textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";

const USUAL = { memory: 1024, cpus: 1, pids: 128, minutes: 10, port: 22 } as const;

const text = { type: "string" } as const;
const FOR_CONTAINER = {
  write: { type: "boolean" },
  memory: text,
  cpus: text,
  pids: text,
  program: text,
  socket: text,
} as const;
const FOR_REMOTE = {
  user: text,
  folder: text,
  "host-key": text,
  port: text,
  nearby: { type: "boolean" },
  env: { type: "string", multiple: true },
  key: text,
} as const;

export const placesAdd: Command = {
  name: "places add",
  places: ["NAME"],
  options: {
    ...{ image: text, host: text, minutes: text },
    ...FOR_CONTAINER,
    ...FOR_REMOTE,
  },
  summary: "store a container or another computer in which commands may run",
  help: `A model can name the place and nothing more, and you are asked about every single command. It counts only while the flag is on:
${BRAND.command} flags set ${DOCKER_FLAG.flag_id} on, or ${SSH_FLAG.flag_id}.

A container. It has no network, no root, and sees only the project. The image has to be on this computer already:
      --image NAME@sha256:DIGEST   the image by its digest; a tag is refused
      --write                      commands may change what the run may change. Without it they only read
      --memory MB, --cpus N, --pids N   its limits (${USUAL.memory}, ${USUAL.cpus} and ${USUAL.pids})
      --program FILE, --socket FILE     docker and its socket, when they are at no usual place

Another computer, over ssh. There a command can do what its user can do, also outside of the folder:
      --host HOST, --user USER, --folder FOLDER
      --host-key "TYPE KEY"        the first two words of the public key of its ssh server
                                   (there: cat /etc/ssh/ssh_host_ed25519_key.pub)
      --port N                     ${USUAL.port} without it
      --nearby                     it is this computer or one in the same network
      --env NAME                   a variable of config/sandbox.json that goes along; as often as you need
      --key FILE                   a private key without a password that you have made for this place. Without it one is made
      --minutes N                  the longest time of a command (${USUAL.minutes}, and 60 at most)`,
  async run({ given, io, output, kernel, look }) {
    const place = placeIn(given);
    const file = textOf(given, "key");
    // Read once and sent to the kernel, which keeps it. It is not shown, and this file is not needed again.
    const key = file === undefined ? {} : { key: await textIn(resolve(io.cwd, file)) };
    const owner = await kernel.owner();
    const stored = await owner
      .call("trust.place_add", { place, ...key })
      .catch(async (error: unknown) => {
        throw await withHelp(error, place, owner);
      });
    output.result(stored, () => stored.public_key ?? look.good(`✓ ${place.name} is stored`));
    if (stored.public_key !== null) {
      output.note(
        look.quiet(
          `· add this line to ~/.ssh/authorized_keys of ${given.options.user} on ${given.options.host}`,
        ),
      );
    }
    const { flag_id } = place.kind === "container" ? DOCKER_FLAG : SSH_FLAG;
    output.note(look.quiet(`· runs can ask for it while the flag is on: flags set ${flag_id} on`));
    return EXIT.success;
  },
};

export const placesList: Command = {
  name: "places list",
  places: [],
  options: {},
  summary: "the containers and other computers that you have stored",
  help: `Take one away: ${BRAND.command} places remove NAME`,
  async run({ output, kernel }) {
    const { places } = kernel.hasHome
      ? await (await kernel.owner()).call("trust.place_list", {})
      : { places: [] };
    output.result({ places }, () =>
      places.length === 0
        ? `no place is stored. Store one: ${BRAND.command} places add NAME --help`
        : places.map(({ place, public_key }) => shown(place, public_key)).join("\n"),
    );
    return EXIT.success;
  },
};

export const placesRemove: Command = {
  name: "places remove",
  places: ["NAME"],
  options: {},
  summary: "take a place away, with its key",
  help: "It counts from the next command on. On the other computer, take the public key out of ~/.ssh/authorized_keys.",
  async run({ given, output, kernel, look }) {
    const owner = await kernel.owner();
    const gone = await owner.call("trust.place_remove", { name: given.places[0] ?? "" });
    output.result(gone, () => look.good(`✓ ${gone.name} is gone`));
    return EXIT.success;
  },
};

function shown(place: Place, publicKey: string | null): string {
  const time = `at most ${place.minutes} minutes`;
  if (place.kind === "container") {
    const may = place.access === "write" ? "may change the project" : "only reads the project";
    const limits = `${place.memory_mb} MB, ${place.cpus} processors, ${place.pids} processes`;
    return `${place.name}: a container that ${may}, ${time}\n  ${place.image}\n  ${limits}`;
  }
  const where = `${place.user}@${place.host}:${place.port}`;
  return `${place.name}: another computer, ${where}, in ${place.folder}, ${time}\n  ${publicKey ?? "its key is missing"}`;
}

async function textIn(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new UsageError(`the key cannot be read: ${(error as Error).message}`);
  }
}

/** As in the contract of a place. The kernel decides; this only finds the words for a person. */
const BY_DIGEST = /@sha256:[0-9a-f]{64}$/u;

/** The two refusals of the kernel that a person meets first, with what to type instead. Any other error stays as it is. */
async function withHelp(error: unknown, place: Place, owner: KernelClient): Promise<unknown> {
  // The client refuses what does not fit the contract before it is sent, and that is a refusal like the one of the kernel.
  if (!(error instanceof KernelError) || error.outcome === "unknown_outcome") return error;
  if (place.kind === "container" && !BY_DIGEST.test(place.image)) {
    const image = oneLine(place.image.split("@")[0] ?? "", 200);
    return new UsageError(
      `--image takes an image by its digest: NAME@sha256: and 64 signs. "${oneLine(place.image, 200)}" is none, and a tag can be another program tomorrow. The digest of an image that was pulled: docker image inspect --format '{{index .RepoDigests 0}}' ${image}`,
    );
  }
  const { places } = await owner.call("trust.place_list", {});
  if (!places.some((one) => one.place.name === place.name)) return error;
  return new UsageError(
    `a place called ${oneLine(place.name, 64)} is stored already. Take it away first: ${BRAND.command} places remove ${oneLine(place.name, 64)}`,
  );
}

/** What is wrong with a value is said by the kernel. Here is only decided which kind of place this is. */
function placeIn(given: Given): Place {
  const name = given.places[0] ?? "";
  const isContainer = given.options.image !== undefined;
  if (isContainer === (given.options.host !== undefined)) {
    throw new UsageError("a place needs --image for a container, or --host for another computer");
  }
  const foreign = Object.keys(isContainer ? FOR_REMOTE : FOR_CONTAINER);
  const wrong = foreign.find((option) => given.options[option] !== undefined);
  if (wrong !== undefined) {
    throw new UsageError(
      `--${wrong} is for ${isContainer ? "another computer" : "a container"}, and this is none`,
    );
  }
  const minutes = numberOf(given, "minutes", USUAL.minutes);
  if (isContainer) {
    const [program, socket] = [textOf(given, "program"), textOf(given, "socket")];
    return {
      kind: "container",
      name,
      image: needed(given, "image"),
      access: given.options.write === true ? "write" : "read",
      memory_mb: numberOf(given, "memory", USUAL.memory),
      cpus: numberOf(given, "cpus", USUAL.cpus),
      pids: numberOf(given, "pids", USUAL.pids),
      minutes,
      ...(program === undefined ? {} : { program }),
      ...(socket === undefined ? {} : { socket }),
    };
  }
  const { env } = given.options;
  return {
    kind: "remote",
    name,
    host: needed(given, "host"),
    port: numberOf(given, "port", USUAL.port),
    user: needed(given, "user"),
    folder: needed(given, "folder"),
    // The third word of the file on the other computer is a name for people.
    host_key: needed(given, "host-key").trim().split(/\s+/u).slice(0, 2).join(" "),
    minutes,
    env: Array.isArray(env) ? [...env] : [],
    ...(given.options.nearby === true ? { is_nearby: true } : {}),
  };
}

function needed(given: Given, option: string): string {
  const value = textOf(given, option);
  if (value === undefined) throw new UsageError(`this place needs --${option}`);
  return value;
}

function numberOf(given: Given, option: string, usual: number): number {
  const value = textOf(given, option);
  if (value === undefined) return usual;
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number)) {
    throw new UsageError(`--${option} is a number, and "${value}" is none`);
  }
  return number;
}
