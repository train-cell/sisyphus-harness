/**
 * What a new version of a plugin has different from the one in use, for the person who decides about it (plan §12): its files, its rights, its
 * tools, and the words that a model reads. The version in use is read from the store, never from a folder. Every word of it is the text of a
 * stranger, and whoever shows it cleans it (`aFact`, `said`).
 */
import { OrganError, type OrganManifest, readTools, TOOLS_FILE } from "@harness/organ-sdk";
import { type Differs, differs } from "@harness/organ-sdk/hub";

type How = "new" | "gone" | "other";

type Who = Pick<OrganManifest, "owner" | "kind" | "ring">;

export interface Changed extends Differs {
  readonly versions: readonly [was: string, is: string];
  readonly was: Who;
  readonly is: Who;
  readonly files: readonly { readonly path: string; readonly how: How }[];
  /** `arguments` and `reads_only` say of a tool that stays what of it is another one. */
  readonly tools: readonly {
    readonly name: string;
    readonly how: How;
    readonly arguments: boolean;
    /** It said that it only reads, and does not say so any more. */
    readonly writes_now: boolean;
  }[];
  /** What a model reads: what a tool does, and the texts of a skill by their lines. */
  readonly words: readonly {
    readonly where: string;
    readonly was: string | null;
    readonly is: string | null;
  }[];
  readonly texts: readonly {
    readonly path: string;
    readonly more: number;
    readonly less: number;
  }[];
}

interface Version {
  readonly manifest: OrganManifest;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** A model gets the text of a skill from these. */
const TEXT = /\.(?:md|txt)$/iu;
/** Written anew for each version, and shown as rights and words. */
const OWN = "organ.json";

export function whatChanged(was: Version, is: Version): Changed {
  const paths = [...new Set([...was.files.keys(), ...is.files.keys()])]
    .filter((path) => path !== OWN)
    .toSorted();
  const files = paths.flatMap((path) => {
    const how = howOf(was.files.get(path), is.files.get(path), isSame);
    return how === null ? [] : [{ path, how }];
  });
  const [had, has] = [toolsIn(was), toolsIn(is)];
  const names = [...new Set([...had.keys(), ...has.keys()])];
  const tools = names.flatMap((name) => {
    const [old, now] = [had.get(name), has.get(name)];
    const how = howOf(old, now, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    if (how === null) return [];
    const isBoth = old !== undefined && now !== undefined;
    return [
      {
        ...{ name, how },
        arguments: isBoth && JSON.stringify(old.input_schema) !== JSON.stringify(now.input_schema),
        writes_now: isBoth && old.reads_only && !now.reads_only,
      },
    ];
  });
  const words = [
    { where: "", was: was.manifest.purpose, is: is.manifest.purpose },
    ...names.map((name) => ({
      where: name,
      was: had.get(name)?.description ?? null,
      is: has.get(name)?.description ?? null,
    })),
  ].filter((one) => one.was !== one.is);
  const texts = files
    .filter(({ path }) => TEXT.test(path))
    .map(({ path }) => ({ path, ...linesOf(was.files.get(path), is.files.get(path)) }));
  const versions = [was.manifest.version, is.manifest.version] as const;
  const who = ({ manifest: { owner, kind, ring } }: Version): Who => ({ owner, kind, ring });
  return {
    ...{ ...differs(was.manifest, is.manifest), versions, was: who(was), is: who(is) },
    ...{ files, tools, words, texts },
  };
}

function howOf<T>(
  was: T | undefined,
  is: T | undefined,
  same: (was: T, is: T) => boolean,
): How | null {
  if (was === undefined) return is === undefined ? null : "new";
  if (is === undefined) return "gone";
  return same(was, is) ? null : "other";
}

const isSame = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

/** Only a tool pack has some. One whose list cannot be read is refused by the kit, and here it has none. */
function toolsIn({ files }: Version) {
  if (!files.has(TOOLS_FILE)) return new Map();
  try {
    const tools = readTools([...files].map(([path, bytes]) => ({ path, bytes })));
    return new Map(tools.map((tool) => [tool.name, tool]));
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    return new Map();
  }
}

/** Lines that only one of the two has, each as often as it stands there. */
function linesOf(was: Uint8Array | undefined, is: Uint8Array | undefined) {
  const counts = new Map<string, number>();
  const linesIn = (bytes: Uint8Array | undefined): string[] =>
    bytes === undefined || bytes.length === 0
      ? []
      : new TextDecoder().decode(bytes).replace(/\n$/u, "").split("\n");
  for (const line of linesIn(is)) counts.set(line, (counts.get(line) ?? 0) + 1);
  for (const line of linesIn(was)) counts.set(line, (counts.get(line) ?? 0) - 1);
  const sums = [...counts.values()];
  return {
    more: sums.reduce((sum, count) => sum + Math.max(0, count), 0),
    less: sums.reduce((sum, count) => sum + Math.max(0, -count), 0),
  };
}
