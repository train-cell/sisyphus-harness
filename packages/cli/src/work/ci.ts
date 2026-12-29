/**
 * The file with which GitHub Actions or GitLab lets a model read a change before a person does (extras §2). Somebody copies it into a project, so it
 * has only what they can check: a release of their own, held to the digest of its list; the right to read and no other; the key from the secrets of
 * that place, handed to the kernel through a pipe; and a limit of money.
 */
import { BRAND } from "@harness/protocol";

export type Place = "github" | "gitlab";
export const PLACES: readonly Place[] = ["github", "gitlab"];

export interface CiWish {
  /** The folder on the network with the files of a release. */
  readonly release: string;
  /** SHA-256 of the file SHA256SUMS in it. That file has the digests of all the others. */
  readonly sums: string;
  readonly provider: string;
  readonly model: string;
  /** The name under which the kernel keeps the key. */
  readonly secret: string;
  readonly price: string;
  readonly mostCost: string;
}

/** The name of the secret in the settings of that place. */
export const KEY = "HARNESS_MODEL_KEY";
/** Made of the text of a project that others change, so nothing of it stands in the script itself: it comes in as variables. */
const VALUES = (wish: CiWish): readonly (readonly [string, string])[] => [
  ["RELEASE", wish.release],
  ["SUMS", wish.sums],
  ["MODEL", wish.model],
  ["PRICE", wish.price],
  ["MOST_COST", wish.mostCost],
];

/**
 * GitHub obeys a line of the log that begins with `::`, and a model can write such a line because the change has told it to. Until the end of the
 * script no line is an order; the word that ends this is made for each run.
 */
const DEAF = `
quiet="$(uuidgen)"
echo "::stop-commands::$quiet"
trap 'echo "::$quiet::"' EXIT`;
const HEARS_AGAIN = 'echo "::$quiet::"; ';

/**
 * The same for both places. The umask is for the kernel, which takes no settings that others can write. At the end the key goes out of the kernel
 * again, because a runner of your own is still there afterwards.
 */
const script = ({ provider, secret }: CiWish, place: Place): string => {
  const run = BRAND.command;
  const [deaf, hears] = place === "github" ? [DEAF, HEARS_AGAIN] : ["", ""];
  return `set -euo pipefail
umask 077${deaf}
folder="$(mktemp -d)"
cd "$folder"
get() { curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --output "$1" "$RELEASE/$1"; }
get SHA256SUMS
echo "$SUMS  SHA256SUMS" | shasum -a 256 --check --quiet
for name in $(awk '{ print $2 }' SHA256SUMS | grep -E '^[A-Za-z0-9._-]+$' | grep -v '[.]dmg$'); do get "$name"; done
shasum -a 256 --ignore-missing --check --quiet SHA256SUMS
python3.12 installer.py install --archive ${run}-*-macos-arm64.tar.gz --sums SHA256SUMS --place "$folder/program"
export APP_HOME="$folder/home" PATH="$folder/program/current/bin:$PATH"
mkdir -p "$APP_HOME/config"
echo "{\\"day\\":{\\"max_cost_usd\\":$MOST_COST}}" > "$APP_HOME/config/limits.json"
${run} models add ${provider} "$MODEL" --price "$PRICE"
trap '${hears}${run} key delete ${secret}' EXIT
printf %s "$KEY" | ${run} key set ${secret}
unset KEY
cd "$PROJECT"
${run} check-changes "$BASE" --max-cost "$MOST_COST"`;
};

const indented = (text: string, by: number): string =>
  text
    .split("\n")
    .map((line) => (line === "" ? "" : " ".repeat(by) + line))
    .join("\n");

const variables = (wish: CiWish, by: number): string =>
  indented(
    VALUES(wish)
      .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
      .join("\n"),
    by,
  );

/** The digests are those of the versions that this project itself uses (`.github/workflows/ci.yml`). */
const ACTIONS = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  node: "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0",
  python: "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0",
} as const;

const github = (
  wish: CiWish,
): string => `# A model reads each pull request before a person does. What it finds stands in the log of this job, and the job is red when
# something important was found. It writes no comment and changes nothing. Put this into .github/workflows/second-look.yml, and the key of
# ${wish.provider} into the secrets of the repository as ${KEY}.
name: second look

on:
  pull_request:

permissions:
  contents: read

concurrency:
  group: second-look-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  look:
    # A pull request from a fork gets no secrets, so nobody from outside can spend the money of the key.
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: macos-15
    timeout-minutes: 30
    steps:
      - uses: ${ACTIONS.checkout}
        with:
          persist-credentials: false
          fetch-depth: 0
      - uses: ${ACTIONS.node}
        with:
          node-version: 26.14.0
      - uses: ${ACTIONS.python}
        with:
          python-version: "3.12"
      - name: A second look
        env:
          KEY: \${{ secrets.${KEY} }}
          BASE: \${{ github.event.pull_request.base.sha }}
          PROJECT: \${{ github.workspace }}
${variables(wish, 10)}
        run: |
${indented(script(wish, "github"), 10)}
`;

const gitlab = (
  wish: CiWish,
): string => `# A model reads each merge request before a person does. What it finds stands in the log of this job, and the job is red when
# something important was found. It writes no comment and changes nothing. Add this to .gitlab-ci.yml, and the key of ${wish.provider}
# to the CI/CD variables of the project as ${KEY}, masked and hidden. It needs a runner on a Mac with Apple silicon that
# has the tag "macos", with Node 26 and Python 3.12.
second-look:
  stage: test
  rules:
    # A merge request from a fork does not get the key, so nobody from outside can spend its money.
    - if: $CI_PIPELINE_SOURCE == "merge_request_event" && $CI_MERGE_REQUEST_SOURCE_PROJECT_ID == $CI_PROJECT_ID
  tags: [macos]
  timeout: 30 minutes
  interruptible: true
  variables:
    GIT_DEPTH: "0"
${variables(wish, 4)}
  script:
    - |
      export KEY="$${KEY}" BASE="$CI_MERGE_REQUEST_DIFF_BASE_SHA" PROJECT="$CI_PROJECT_DIR"
      unset ${KEY}
${indented(script(wish, "gitlab"), 6)}
`;

export const ciFileOf = (place: Place, wish: CiWish): string =>
  place === "github" ? github(wish) : gitlab(wish);
