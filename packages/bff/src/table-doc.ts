/**
 * Writes docs/guides/API.md out of the table (plan Appendix C). A test fails when the file and this text differ, so the guide cannot
 * say a route exists when the table does not have it. To write the file again: `node packages/bff/src/table-doc.ts --write`.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Entry, TABLE } from "./table.ts";

const GROUPS: Readonly<Record<string, string>> = {
  system: "System",
  auth: "Sign-in",
  devices: "Devices",
  runs: "Runs",
  sessions: "Sessions and approvals",
  approvals: "Approvals",
  snapshots: "Time travel and blobs",
  evolution: "Evolution and growth",
  organs: "Organs, skills, hooks, soul and tokenizer",
  tokenizer: "Tokenizer",
  providers: "Providers, secrets, MCP and webhooks",
  secrets: "Secrets",
  memory: "Memory",
  cron: "Cron, gateways and voice",
  gateways: "Gateways",
  voice: "Voice",
  telemetry: "Telemetry and hardware",
  arena: "Arena, flags and profiles",
  files: "Files and preview",
};

const WHO: Readonly<Record<Entry["who"], string>> = {
  public: "nobody (no session)",
  session: "a signed-in session",
  local: "a session started at this computer",
};

const cell = (text: string): string => text.replaceAll("|", "\\|");
const yes = (value: boolean): string => (value ? "yes" : "no");
const list = (items: readonly string[]): string =>
  items.length === 0 ? "none" : items.map((item) => `\`${item}\``).join(", ");

function lineOf(entry: Entry): string {
  const status = entry.missing === null ? "built" : `unavailable: ${entry.missing}`;
  const fields = [
    `\`${entry.method} ${entry.path}\``,
    entry.homeOnly ? `${WHO[entry.who]}, over the home network alone` : WHO[entry.who],
    yes(entry.mobile),
    list(entry.query),
    list(entry.body),
    yes(entry.command),
    yes(entry.revision),
    entry.answer,
    list(entry.via),
    status,
  ];
  return `| ${fields.map(cell).join(" | ")} |`;
}

/** The whole guide. Its order is the order of the groups and the rows of the table. */
export function renderApiGuide(table: readonly Entry[] = TABLE): string {
  const sections = Object.keys(GROUPS).flatMap((group) => {
    const rows = table.filter((entry) => entry.group === group);
    if (rows.length === 0) return [];
    return [
      `## ${GROUPS[group]}`,
      "",
      "| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...rows.map(lineOf),
      "",
    ];
  });
  const outside = table.filter((entry) => entry.inPlan === false);
  const extra =
    outside.length === 0
      ? []
      : [
          "## Further routes",
          "",
          "The plan of the program does not name these routes. The page uses them, or asks what the server has.",
          "",
          "| Route | Who may call | Mobile | Query | Body | Command ID | Revision | Answer | Kernel methods | Status |",
          "|---|---|---|---|---|---|---|---|---|---|",
          ...outside.map(lineOf),
          "",
        ];
  const head = [
    "# The local API",
    "",
    "This file is written from `packages/bff/src/table.ts` by `packages/bff/src/table-doc.ts`. Do not edit it by hand: a test fails when",
    "it differs from the table. The routes live under `/api/v1` on `127.0.0.1:7420`, and every answer is one envelope: `{ v, ok: true,",
    "data, revision }` or `{ v, ok: false, error: { code, message, retry } }`. `retry` is `never`, `safe` or `after_reconcile`.",
    "",
    "A change names a `command_id` (8 to 64 letters, digits, `_` or `-`, see `packages/bff/src/body.ts`). The same ID with the same content gets the same answer; the same ID",
    "with other content is refused. Where a change names an `expected_revision`, the kernel refuses one that is out of date.",
    "",
    "`Who may call`: `a session started at this computer` is a sign-in from the terminal. A paired device never gets it. `Mobile` says",
    "whether the home-network listener serves the route too. A route marked `unavailable` answers 501 `ERR_UNAVAILABLE` with the reason",
    "in its message (`packages/bff/src/table.ts`), and it never answers with an empty success. `Query` names the words behind the question mark, each at most once: any",
    "other one is refused, so a slip of the pen never changes an answer.",
    "",
  ];
  return [...head, ...sections, ...extra].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--write")) {
  const target = fileURLToPath(new URL("../../../docs/guides/API.md", import.meta.url));
  writeFileSync(target, renderApiGuide());
  process.stdout.write(`wrote ${target}\n`);
}
