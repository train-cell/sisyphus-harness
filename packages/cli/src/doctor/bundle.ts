/**
 * The support bundle of `doctor --bundle` (plan §15, R23): what a person can send with a problem, and nothing that names a person, a
 * model, a device, a command or a folder below the home folder. The content is built from a list of what may be in it; then every text
 * in it goes through the credential forms of the tools (`byForm`), and the home folder and the names of the person are taken out. Each
 * place that was taken out, or left out, is counted, so that the preview can say so before anything is written.
 */
import { byForm } from "@harness/tools";
import type { ModelsFile } from "../models/settings.ts";
import { folderShown } from "../output.ts";
import type { Finding } from "./checks.ts";

export interface RunFact {
  readonly state: string;
  readonly state_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  /** Read so that it can be counted and left out: a goal is words of a person. */
  readonly goal: string;
}

export interface Facts {
  readonly version: string;
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  readonly release: string;
  readonly cpus: number;
  readonly memoryGb: number;
  readonly home: string | undefined;
  readonly appHome: string;
  readonly checks: readonly Finding[];
  readonly models: ModelsFile;
  readonly runs: readonly RunFact[];
  /** Names of the person and of the computer. They are taken out of every text, wherever they come from. */
  readonly personal: readonly string[];
}

export interface Redaction {
  readonly what: string;
  readonly count: number;
  readonly why: string;
}

export interface Bundle {
  readonly text: string;
  readonly redactions: readonly Redaction[];
}

/** A reason is a code when it is a word of lower-case letters and underlines, such as `turn_limit`. Any other text can name a file or a person. */
const CODE = /^[a-z][a-z_]{0,39}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const FAILED: ReadonlySet<string> = new Set(["failed", "budget_exhausted"]);
const MOST_RECENT = 10;
/** A shorter name would match inside ordinary words, so it is not taken out. */
const SHORTEST_NAME = 4;

export function bundleOf(facts: Facts): Bundle {
  // The kernel lists the newest run first.
  const failed = facts.runs.filter(({ state }) => FAILED.has(state)).slice(0, MOST_RECENT);
  const content = {
    versions: { harness: facts.version, node: facts.node },
    system: {
      platform: facts.platform,
      arch: facts.arch,
      release: facts.release,
      cpus: facts.cpus,
      memory_gb: facts.memoryGb,
    },
    app_folder: folderShown(facts.appHome, facts.home, "elided"),
    checks: facts.checks.map(({ id, name, state }) => ({ id, name, state })),
    settings: {
      model_chosen: facts.models.default !== null,
      providers: facts.models.providers.length,
      ask_ports: facts.models.ask_ports.length,
    },
    failed_runs: failed.map((run) => ({
      state: run.state,
      reason: run.state_reason !== null && CODE.test(run.state_reason) ? run.state_reason : null,
      created_at: TIME.test(run.created_at) ? run.created_at : null,
      updated_at: TIME.test(run.updated_at) ? run.updated_at : null,
      seconds: secondsOf(run),
    })),
  };

  const tally: Tally = { credentials: 0, home: 0, names: 0 };
  const names = facts.personal
    .filter((name) => name.length >= SHORTEST_NAME)
    .sort((left, right) => right.length - left.length);
  const cleaned = cleanValue(content, { home: facts.home, names }, tally);

  const left = [
    {
      what: `goals of ${facts.runs.length} runs`,
      count: facts.runs.length,
      why: "a goal is words of a person",
    },
    {
      what: "reasons of failed runs that are text",
      count: failed.filter(({ state_reason }) => state_reason !== null && !CODE.test(state_reason))
        .length,
      why: "a text of an error can name a file or a person",
    },
    {
      what: "values of the settings (the model chosen, the providers)",
      count: (facts.models.default === null ? 0 : 1) + facts.models.providers.length,
      why: "a model name, a provider and an address can name a person or be a secret",
    },
    {
      what: `sentences of the checks, of ${facts.checks.length}`,
      count: facts.checks.length,
      why: "some sentences name a model or a folder; the bundle has the name and the state of each check",
    },
    {
      what: "credentials in a text (a secret form)",
      count: tally.credentials,
      why: "a credential is taken out of a text wherever it comes from",
    },
    { what: "the home folder in a text", count: tally.home, why: "it is shown as ~" },
    {
      what: "names of the person and of the computer in a text",
      count: tally.names,
      why: "a name is taken out wherever it comes from",
    },
  ];
  return {
    text: `${JSON.stringify(cleaned, null, 2)}\n`,
    redactions: left.filter(({ count }) => count > 0),
  };
}

function secondsOf(run: RunFact): number | null {
  if (!TIME.test(run.created_at) || !TIME.test(run.updated_at)) return null;
  const ms = Date.parse(run.updated_at) - Date.parse(run.created_at);
  return Math.round(ms / 100) / 10;
}

interface Scrub {
  readonly home: string | undefined;
  readonly names: readonly string[];
}

interface Tally {
  credentials: number;
  home: number;
  names: number;
}

/** Takes out of every text what must not leave: a credential, the home folder, a name. Other values are kept as they are. */
function cleanValue(value: unknown, scrub: Scrub, tally: Tally): unknown {
  if (typeof value === "string") return cleanText(value, scrub, tally);
  if (Array.isArray(value)) return value.map((item) => cleanValue(item, scrub, tally));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cleanValue(item, scrub, tally)]),
    );
  return value;
}

function cleanText(text: string, scrub: Scrub, tally: Tally): string {
  let clean = text;
  const forms = byForm(clean);
  if (forms !== clean) {
    tally.credentials += 1;
    clean = forms;
  }
  if (scrub.home !== undefined && scrub.home.length > 1) {
    const parts = clean.split(scrub.home);
    tally.home += parts.length - 1;
    clean = parts.join("~");
  }
  for (const name of scrub.names) {
    const parts = clean.split(name);
    tally.names += parts.length - 1;
    clean = parts.join("[name]");
  }
  return clean;
}
