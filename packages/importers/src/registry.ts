/**
 * `server.json`, the public form of the registry of MCP (schema of 2025-12-11): the people of a server say with it how it is started and what it
 * wants to know. Here it becomes the settings of one server. It is a text of strangers, so it brings a program of the two places where such
 * programs lie, by its exact version, and nothing that would lead to another one. Nothing is fetched and nothing is started.
 */
import { isSecretName } from "@harness/mcp";
import { oneLine } from "@harness/tools";
import { serverOf } from "./servers.ts";

type Members = { readonly [name: string]: unknown };
/** What the person has said, by the name that the file asks for, without the dashes of an option. */
export type Given = ReadonlyMap<string, readonly string[]>;
/** The names of stored keys, by the name of the variable or the header in which the file wants a key. */
export type NamedKeys = ReadonlyMap<string, string>;

export interface Registered {
  /** The last part of its name, as a server is called here. */
  readonly name: string;
  readonly from: string;
  readonly version: string;
  /** In the form of `config/mcp.json`. */
  readonly settings: Members;
  /** What it also can be told, and was not. Where its people have chosen something, that stands behind it. */
  readonly open: readonly string[];
}

interface Way {
  readonly title: string;
  readonly settings: (inputs: Inputs) => Members;
}

const BY_HAND = "Start it by hand as its people say, or name it with: servers add NAME -- COMMAND";
const MOST_WORDS = 160;
const said = (value: unknown): string =>
  typeof value === "string" ? oneLine(value, MOST_WORDS) : "";

function refuse(why: string): never {
  throw Object.assign(new Error(`this server.json ${why}`), { code: "ERR_MCP_SETTINGS" });
}

export function fromRegistry(
  text: string,
  given: Given,
  take: number | null,
  keys: NamedKeys = new Map(),
): Registered {
  const all = membersIn(text);
  const from = typeof all.name === "string" ? all.name : "";
  if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(from))
    refuse("has no name of the registry, such as io.example/weather");
  const name = from
    .slice(from.indexOf("/") + 1)
    .replace(/[._-]+/g, "-")
    .slice(0, 32)
    .replace(/^-|-$/g, "");
  const inputs = new Inputs(given, keys);
  const settings = wayOf(all, take).settings(inputs);
  inputs.check();
  serverOf(name, settings);
  return { name, from, version: said(all.version), settings, open: inputs.open };
}

function membersIn(text: string): Members {
  try {
    const all: unknown = JSON.parse(text);
    if (typeof all === "object" && all !== null && !Array.isArray(all)) return all as Members;
  } catch {
    // intentionally ignored: the refusal below says it
  }
  return refuse("is no object of JSON");
}

const listOf = (value: unknown): readonly Members[] =>
  Array.isArray(value)
    ? value.filter((one): one is Members => typeof one === "object" && one !== null)
    : [];

function wayOf(all: Members, take: number | null): Way {
  const found = [...listOf(all.packages).map(packageOf), ...listOf(all.remotes).map(remoteOf)];
  const ways = found.filter((one): one is Way => typeof one !== "string");
  if (found.length === 0) refuse("names no program and no address");
  if (ways.length === 0) {
    const byHand = listOf(all.packages).length > 0 ? `. ${BY_HAND}` : "";
    refuse(`cannot be used from here. ${found.join(". ")}${byHand}`);
  }
  const chosen = take === null && ways.length === 1 ? ways[0] : ways[(take ?? 0) - 1];
  return (
    chosen ??
    refuse(
      `names ${ways.length === 1 ? "one way" : `${ways.length} ways`}. Choose with ${ways.map(({ title }, at) => `--take ${at + 1} (${title})`).join(", ")}`,
    )
  );
}

interface Runner {
  readonly command: string;
  /** Always there, whatever the file says. */
  readonly first: readonly string[];
  readonly base: string;
  readonly id: RegExp;
  readonly version: RegExp;
  /** Options that change neither the program nor where it comes from, and the form of their value. */
  readonly options: { readonly [name: string]: RegExp };
}
const ALONE = /^$/;
/**
 * A server starts in the project, and npx looks there first: a `.npmrc` can name another registry, another shell or a file for node, and
 * `package.json` and `node_modules` a program of the project with the name of this one. So its place for all of these is the root of the disk, where only
 * the administrator writes. The program itself still starts in the project. uvx reads nothing of the project.
 */
const NOT_THE_PROJECT = "--prefix=/";
const RUNNERS: { readonly [registry: string]: Runner } = {
  npm: {
    ...{ command: "npx", first: [NOT_THE_PROJECT, "-y"], base: "https://registry.npmjs.org" },
    id: /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i,
    version: /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i,
    options: {
      ...{ "-y": ALONE, "--yes": ALONE, "-q": ALONE, "--quiet": ALONE, "--offline": ALONE },
      ...{ "--prefer-offline": ALONE, "--loglevel": /^[a-z]+$/ },
    },
  },
  pypi: {
    ...{ command: "uvx", first: [], base: "https://pypi.org" },
    // For uvx a name such as `python3.12` is the interpreter and no package.
    id: /^(?!(?:c?python|pypy|graalpy|pyodide)w?[\d.]*$)[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i,
    version: /^\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/,
    options: {
      ...{ "-q": ALONE, "--quiet": ALONE, "--offline": ALONE, "--isolated": ALONE },
      ...{ "-p": /^\d+(?:\.\d+)*$/, "--python": /^\d+(?:\.\d+)*$/ },
    },
  },
};

/** A way, or why this program cannot go it. */
function packageOf(one: Members): Way | string {
  const { registryType: registry, identifier: id, version, transport } = one;
  const what = `${said(registry)} ${said(id)}`;
  const runner = Object.hasOwn(RUNNERS, String(registry)) ? RUNNERS[String(registry)] : undefined;
  if (runner === undefined || typeof id !== "string")
    return `${what} is started by no program that this one knows`;
  if ((transport as Members | undefined)?.type !== "stdio")
    return `${what} opens a port of its own, and nobody here would start it`;
  if (!runner.id.test(id)) return `${what} is no plain name of a package`;
  if (typeof version !== "string" || !runner.version.test(version))
    return `${what} names no exact version, so tomorrow it could be another program`;
  const { registryBaseUrl: base = runner.base, runtimeHint: hint = runner.command } = one;
  if (typeof base !== "string" || base.replace(/\/$/, "") !== runner.base)
    return `${what} comes from a place of its own (${said(base)})`;
  if (hint !== runner.command) return `${what} wants to be started with ${said(hint)}`;
  const { command } = runner;
  return {
    title: `${command} ${id}@${version}`,
    settings(inputs) {
      const before = argumentsOf(one.runtimeArguments, inputs, runner);
      const first = runner.first.filter((word) => !before.includes(word));
      const after = argumentsOf(one.packageArguments, inputs, null);
      const env = pairsOf(one.environmentVariables, inputs, (name) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || LEADS_ELSEWHERE.test(name))
          refuse(`sets ${said(name)}, which can bring another program than the one it names`);
      });
      const args = [...before, ...first, `${id}@${version}`, ...after];
      const { keys } = inputs;
      return {
        command,
        args,
        ...env("env"),
        ...(keys.size === 0 ? {} : { keys: fromPairs(keys) }),
      };
    },
  };
}

/** Variables by which the program that starts it, its language or whatever chooses their version takes code or settings from another place. */
const LEADS_ELSEWHERE =
  /^(?:npm_|uv_|pip_|python|node_|ld_|dyld_|bun_|deno_|ssl|openssl_|git_|xdg_|corepack_|(?:asdf|fnm|mise|nodenv|nvm|pyenv|volta)_|(?:https?|all)_proxy$|(?:curl|requests)_ca_bundle$|path$|prefix$|destdir$|home$|shell$|env$|bash_env$|zdotdir$)/i;

function remoteOf(one: Members): Way | string {
  const { type, url } = one;
  if (typeof url !== "string" || type !== "streamable-http")
    return `${said(url) || "an address"} speaks ${said(type) || "an unknown form"}, and only streamable-http is spoken here`;
  return {
    title: said(url),
    settings: (inputs) => {
      const address = inputs.filled(url, one.variables, (name, value) => {
        // It fills one place of the address. With a sign that ends one it would lead to another host or path.
        if (!/^[\w.~-]+$/.test(value) || /^\.+$/.test(value))
          refuse(`has a place ${said(name)} in its address, for letters, digits, dots and dashes`);
      });
      const headers = pairsOf(one.headers, inputs, () => undefined);
      const [key, ...more] = inputs.keys;
      if (more.length > 0) refuse("wants several keys in its headers, and an address gets one");
      return {
        ...{ type: "http", url: address },
        ...headers("headers"),
        ...(key === undefined ? {} : { key: keyIn(key[0], key[1], listOf(one.headers)) }),
      };
    },
  };
}

/** How the kernel adds the key: `Authorization` has the word Bearer before it, unless the file writes the key there alone. */
function keyIn(header: string, name: string, headers: readonly Members[]): Members {
  const { value } = headers.find((one) => one.name === header) ?? {};
  const isBearer = /^authorization$/i.test(header) && !String(value ?? "").startsWith("{");
  return isBearer ? { name } : { name, header };
}

/** The words of a command. For the program that starts it only the options that `runner` allows. */
function argumentsOf(all: unknown, inputs: Inputs, runner: Runner | null): string[] {
  return listOf(all).flatMap((one) => {
    const option = one.type === "named" && typeof one.name === "string" ? one.name : null;
    const label = option ?? (typeof one.valueHint === "string" ? one.valueHint : "");
    const values = inputs.valuesOf(label, one);
    if (runner !== null) {
      const form = option === null ? undefined : runner.options[option];
      if (form === undefined || values.some((value) => !form.test(value)))
        refuse(
          `gives ${runner.command} ${said(option ?? values[0]) || "a word"} on the way, which can bring another program than the one it names`,
        );
    }
    if (option === null) return values;
    return values.flatMap((value) => (value === "" ? [option] : [option, value]));
  });
}

/** Variables or headers, as a member with this name, or none when there are none. */
function pairsOf(
  all: unknown,
  inputs: Inputs,
  check: (name: string) => void,
): (member: string) => Members {
  const pairs = listOf(all).flatMap((one) => {
    const name = typeof one.name === "string" ? one.name : "";
    check(name);
    return inputs
      .valuesOf(name, one, { isKey: isSecretName(name), isPlace: true })
      .map((value) => [name, value] as const);
  });
  return (member) => (pairs.length === 0 ? {} : { [member]: fromPairs(pairs) });
}

const fromPairs = (pairs: Iterable<readonly [string, string]>): Members =>
  Object.fromEntries(pairs);

/** Whether the key is all that stands there. The kernel writes the key itself and nothing around it but the word Bearer. */
function isWhole(name: string, value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  const alone = /^authorization$/i.test(name) ? value.replace(/^Bearer /, "") : value;
  return /^\{[^{}]+\}$/.test(alone);
}

/** What the file asks for and what the person has said, one beside the other. */
class Inputs {
  readonly open: string[] = [];
  readonly #given: Given;
  readonly #asked = new Set<string>();
  readonly #fixed = new Set<string>();
  readonly #missing: string[] = [];
  /** Where a stored key goes, and its name. */
  readonly keys = new Map<string, string>();
  readonly #named: NamedKeys;
  /** Keys that nobody has named, and keys that no name helps, because they stand inside of something. */
  readonly #needed: string[] = [];
  readonly #inside: string[] = [];

  constructor(given: Given, named: NamedKeys) {
    this.#given = given;
    this.#named = named;
  }

  /** The values of an argument, a variable or a header. None when nobody has said it and nobody has to. */
  valuesOf(
    name: string,
    input: Members,
    { isKey = false, isPlace = false } = {},
  ): readonly string[] {
    const { value, variables } = input;
    if (typeof value === "string") {
      this.#fixed.add(bare(name));
      const inside = Object.values((variables as Members | undefined) ?? {});
      const hasKey = inside.some((one) => (one as Members | null)?.isSecret === true);
      if (isKey || input.isSecret === true || hasKey)
        return this.#key(name, input, isPlace && isWhole(name, value));
      return [this.filled(value, variables, () => undefined)];
    }
    if (isKey || input.isSecret === true) return this.#key(name, input, isPlace);
    const said = this.#said(name, input);
    if (said !== null) return said;
    if (input.isRequired === true) this.#missing.push(lineOf(name, input));
    else this.open.push(`${shownName(name)}${about(input)}`);
    return [];
  }

  /** A text with `{places}`. Its people send it always, so every place of it is needed. One that they do not explain stays as it is. */
  filled(text: string, variables: unknown, check: (name: string, value: string) => void): string {
    const known = (variables ?? {}) as Members;
    return text.replace(/\{([^{}]+)\}/g, (all, name: string) => {
      if (!Object.hasOwn(known, name)) return all;
      const input = (known[name] ?? {}) as Members;
      if (input.isSecret === true || isSecretName(name)) {
        this.#key(name, { ...input, isRequired: true }, false);
        return all;
      }
      const fixed = typeof input.value === "string" ? [input.value] : null;
      const [value] = fixed ?? this.#said(name, input) ?? [];
      if (value === undefined) {
        this.#missing.push(lineOf(name, input));
        return all;
      }
      check(name, value);
      return value;
    });
  }

  /** Everything at once, so that nobody has to come back once for each. */
  check(): void {
    if (this.#inside.length > 0)
      refuse(
        `needs a key: ${this.#inside.join(", ")}. It stands in an address, in a word of the command or inside of another text, and a stored key goes only alone into a variable or a header. So this server cannot be used here`,
      );
    if (this.#needed.length > 0)
      refuse(
        `needs a key: ${this.#needed.join(", ")}. The file with your servers is plain text, so no key goes into it. Store the key with: key set NAME. Then name it: ${this.#needed.map((name) => `--key ${name}=NAME`).join(" ")}`,
      );
    for (const name of this.#named.keys()) {
      if (this.keys.has(name)) continue;
      refuse(
        this.#asked.has(name) || this.#fixed.has(name)
          ? `wants no key in ${shownName(name)}`
          : `asks for no key ${shownName(name)}`,
      );
    }
    for (const name of this.#given.keys()) {
      if (this.#asked.has(name)) continue;
      const names = [...this.#asked].map(shownName).join(", ");
      refuse(
        this.#fixed.has(name)
          ? `has set ${shownName(name)} already, and it is not for you to choose`
          : `asks for no ${shownName(name)}. It asks for ${names || "nothing"}`,
      );
    }
    if (this.#missing.length > 0) refuse(`wants to know more. Add ${this.#missing.join(" and ")}`);
  }

  #said(name: string, input: Members): readonly string[] | null {
    this.#asked.add(bare(name));
    const given = this.#given.get(bare(name));
    if (given === undefined) {
      if (typeof input.default !== "string") return null;
      this.open.push(`${shownName(name)}${about(input)} (now ${said(input.default)})`);
      return [input.default];
    }
    const choices = Array.isArray(input.choices) ? input.choices : null;
    if (given.length > 1 && input.isRepeated !== true) refuse(`takes ${shownName(name)} only once`);
    for (const value of given) {
      if (choices !== null && !choices.includes(value))
        refuse(`takes for ${shownName(name)} one of these: ${choices.map(said).join(", ")}`);
      if (input.format === "number" && !/^-?\d+(?:\.\d+)?$/.test(value))
        refuse(`takes for ${shownName(name)} a number`);
      if (input.format === "boolean" && !/^(?:true|false)$/.test(value))
        refuse(`takes for ${shownName(name)} true or false`);
      if (input.format === "filepath" && !value.startsWith("/"))
        refuse(`takes for ${shownName(name)} a whole path, from / on`);
    }
    return given;
  }

  /** A key is never a value of this file. `canGo`: it stands alone in a variable or a header, so the kernel can put a stored one there. */
  #key(name: string, input: Members, canGo: boolean): readonly string[] {
    const isTyped = this.#given.has(bare(name));
    const stored = this.#named.get(name);
    this.#asked.add(bare(name));
    if (canGo && stored !== undefined && !isTyped) this.keys.set(name, stored);
    else if (input.isRequired === true || isTyped || stored !== undefined)
      (canGo ? this.#needed : this.#inside).push(shownName(name));
    else this.open.push(`${shownName(name)}${about(input)} (a key, and none goes into this file)`);
    return [];
  }
}

const bare = (name: string): string => name.replace(/^-+/, "");
const shownName = (name: string): string => oneLine(bare(name), 80);
const about = (input: Members): string => {
  const words = said(input.description);
  return words === "" ? "" : `: ${words}`;
};
const lineOf = (name: string, input: Members): string => {
  const choices = Array.isArray(input.choices)
    ? `one of ${input.choices.map(said).join(", ")}`
    : "";
  const words = [said(input.description), choices].filter((one) => one !== "").join("; ");
  return `--set ${shownName(name)}=…${words === "" ? "" : ` (${words})`}`;
};
