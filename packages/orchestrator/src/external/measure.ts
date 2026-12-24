/**
 * The files by which work is measured: the tests, and what says how they run. A worker from outside could make every check pass by changing
 * them, so it may do that only where its part names them. It is a rule about names. What a change of the tested code itself hides from the
 * tests is a question for our review.
 */
import { outside } from "../board/scope.ts";

/** Tests that were there. A new one takes nothing away. */
const TESTS =
  /(?:^|\/)(?:[Tt]ests?|[A-Z]\w*Tests?|__tests__|[Ss]pecs?|e2e|__snapshots__|testdata)\/|(?:^|\/)test_[^/]+\.\w+$|(?:^|\/)(?:tests?|specs?)\.(?!(?:md|txt|rst)$)\w+$|[._-](?:test|tests|spec)\.\w+$|(?:^|\/)[^/]*Tests?\.(?:java|kt|swift|cs|php|scala)$/;

/** What says how the tests run. A new one counts too, because it can switch every test off. */
const SETTINGS = [
  /package\.json|pnpm-workspace\.yaml|\.npmrc|tsconfig[^/]*\.json|deno\.jsonc?|bunfig\.toml|\.mocharc[^/]*/,
  /(?:vite|vitest|jest|playwright|cypress|karma|ava|babel)[^/]*\.(?:conf|config|setup|workspace)\.\w+/,
  /(?:GNUm|[Mm])akefile|[Jj]ustfile|CMakeLists\.txt|Cargo\.toml|build\.rs|go\.(?:mod|work)/,
  /pyproject\.toml|\.?pytest\.(?:ini|toml)|tox\.ini|setup\.cfg|(?:conftest|noxfile)\.py/,
  /Gemfile|Rakefile|\.rspec|Package\.swift|composer\.json|phpunit\.xml(?:\.dist)?/,
  /pom\.xml|(?:build|settings)\.gradle(?:\.kts)?/,
  // It says how a change is shown, and with it a file can be hidden from whoever reads the change.
  /\.gitattributes/,
];
const HOW = new RegExp(
  `(?:^|/)(?:${SETTINGS.map(({ source }) => source).join("|")})$|(?:^|/)\\.cargo/config|^\\.github/workflows/`,
);

/** A program in front of a script that it runs. */
const RUNNER = /^(?:sh|bash|zsh|node|bun|deno|python3?|ruby|perl)$/;

export interface Changed {
  /** Everything that was changed, added or taken away. */
  readonly files: readonly string[];
  /** Those of them that were there before. */
  readonly existed: readonly string[];
  /** The places of the part. */
  readonly scope: readonly string[];
  /** The checks of the task. */
  readonly commands: readonly string[];
}

/** The changed files that measure the work and that the part does not name. */
export function measuresIn({ files, existed, scope, commands }: Changed): readonly string[] {
  const scripts = new Set(commands.flatMap(scriptsOf));
  const before = new Set(existed);
  const isMeasure = (file: string) =>
    HOW.test(file) || scripts.has(file) || (before.has(file) && TESTS.test(file));
  // A place that is itself such a file or a folder of tests was given on purpose.
  const named = scope.filter((place) => HOW.test(place) || TESTS.test(place) || isFolder(place));
  return outside(files.filter(isMeasure), [...named, ...scope.filter((one) => scripts.has(one))]);
}

const isFolder = (place: string): boolean => TESTS.test(`${place}/`);

/** The scripts that a command starts. A file that it only reads is no part of the measure. */
function scriptsOf(command: string): readonly string[] {
  return command.split(/&&|\|\||[;|\n]/).flatMap((part) => {
    const words = part.trim().split(/\s+/);
    const at = words.findIndex((word) => !/^\w+=/.test(word));
    const [first = "", second = ""] = at === -1 ? [] : words.slice(at);
    const script = RUNNER.test(first) ? second : first;
    return script === "" || script.startsWith("-") ? [] : [script.replace(/^(?:\.\/)+/, "")];
  });
}
