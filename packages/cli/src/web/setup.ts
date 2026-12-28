/**
 * What a person has set up on this computer, for the page's `site` port (plan Appendix C): the doctor, the skills, the senders of webhooks,
 * the servers of MCP tools and the policies of the context. Each one is the function behind the command, or the reading that a run makes.
 */

import { join } from "node:path";
import type {
  Site,
  SiteChangeFile,
  SiteChangeLines,
  SiteModelPolicies,
  SiteNetwork,
  SitePolicies,
  SitePolicy,
  SiteSkills,
  SiteToolServer,
  SiteToolServers,
} from "@harness/bff";
import { type Call, SystemClock } from "@harness/cron";
import {
  dropOwnServer,
  type FoundServer,
  readOwn,
  readProject,
  setOwnServer,
} from "@harness/importers";
import { BRAND, type KernelClient, type Proposal, type ProposalPage } from "@harness/protocol";
import { CAREFUL, type ModelProfile, readProfiles } from "@harness/router";
import { type MemoryProgram, RuntimeError } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import { costsOf, NOTHING as NO_COSTS } from "../commands/costs.ts";
import { daemonViewOf } from "../daemon/view.ts";
import { findingsOf } from "../doctor/checks.ts";
import { NotAvailable } from "../errors.ts";
import { dropSender, newSecret, sendersOf, setSender } from "../gateway/senders.ts";
import { filesOfChange } from "../history/lines.ts";
import { inTurn } from "../in-turn.ts";
import { type KernelDoor, kernelFor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import { storedParts } from "../parts/in-use.ts";
import { policyId, policyIn } from "../parts/rules.ts";
import { policyOf } from "../parts/run-parts.ts";
import type { FileChange } from "../tui/changes.ts";
import { storedFlags } from "../work/flags.ts";
import { jobsViewOf, proposeJobOf, resumeJobOf, saveJobOf } from "../work/jobs.ts";
import { networkNow } from "../work/network.ts";
import { storedProfiles } from "../work/profile.ts";
import { storageOf } from "../work/storage.ts";
import { VoiceStatusError, voiceProgramThere, voiceStatusAsked } from "../work/voice.ts";
import { bundleOf } from "./bundle.ts";
import { asked, memoryProgramOf, NOT_SET_UP } from "./memory.ts";
import { moveOrganOf, organsViewOf } from "./organs.ts";

type Env = Readonly<Record<string, string | undefined>>;

type OneAtATime = <T>(job: () => Promise<T>) => Promise<T>;

type SetupSite = Pick<
  Site,
  | "doctor"
  | "skills"
  | "changeSkill"
  | "senders"
  | "addSender"
  | "dropSender"
  | "toolServers"
  | "network"
  | "storage"
  | "voiceStatus"
  | "jobsView"
  | "daemonView"
  | "proposeJob"
  | "saveJob"
  | "resumeJob"
  | "addToolServer"
  | "dropToolServer"
  | "contextPolicies"
  | "linesOfChange"
  | "bundleOfChange"
  | "organsView"
  | "moveOrgan"
  | "costsView"
>;

/** So long the doctor may look. Each of its checks has a shorter limit of its own. */
const DOCTOR_MS = 60_000;
const OWN_SERVERS = "config/mcp.json";

/** The longest list of parts that is read at once to find one candidate. */
const PART_PAGE = 200;

/** The proposal of one candidate, found through the part that it changes. `null`: the kernel has no such candidate. */
async function proposalOf(
  system: Pick<KernelClient, "call">,
  candidate_id: string,
): Promise<Proposal | null> {
  let artifact_id: string;
  try {
    ({ artifact_id } = await system.call("promotion.rollout", { candidate_id }));
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
  let cursor: string | null = null;
  do {
    const page: ProposalPage = await system.call("promotion.candidates", {
      artifact_id,
      limit: PART_PAGE,
      cursor,
    });
    const found = page.items.find(({ candidate }) => candidate.candidate_id === candidate_id);
    if (found !== undefined) return found;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return null;
}

/** One file of a change as the page reads it: the lines are the terminal's, and nothing is counted again. */
export const fileOf = (file: FileChange): SiteChangeFile => ({
  path: file.path,
  how: file.how,
  added: file.added,
  removed: file.removed,
  lines: file.lines,
  why: file.why,
  missing: file.missing ?? 0,
});

/** A file of a change for a list: its numbers, and every line of it left out. */
const withoutLines = (file: SiteChangeFile): SiteChangeFile => ({
  ...file,
  lines: [],
  missing: file.missing + file.lines.length,
});
/** So many changes are remembered. A list shows a few dozen, and the oldest one is forgotten first. */
const MOST_COUNTED = 1_000;

export function setupSiteOf(given: {
  readonly appHome: string;
  readonly env: Env;
  /** The folder of the project of the page, if it has one. */
  readonly root: string | null;
  readonly program: MemoryProgram | null;
  /** Within this page, so that many changes at once do not open many connections to the kernel. */
  readonly oneAtATime: OneAtATime;
}): SetupSite {
  const { appHome, env, root, program, oneAtATime } = given;
  const withKernel = kernelFor(env);
  /** The versions of a change are what their digests say, for good, so its numbers are counted once. */
  const counted = new Map<string, readonly SiteChangeFile[]>();
  const serversInTurn = (change: () => Promise<void>): Promise<void> =>
    oneAtATime(() => withKernel((kernel) => inTurn(kernel, OWN_SERVERS, change)));
  return {
    doctor: () =>
      withKernel(async (kernel) => {
        const signal = AbortSignal.timeout(DOCTOR_MS);
        // The page is for the person at this computer, like the terminal.
        const around = { env, kernel, signal, asksServers: true, isReport: false };
        const checks = await findingsOf(around);
        return { is_ready: checks.every(({ state }) => state !== "missing"), checks };
      }),
    voiceStatus: async () => {
      if (!voiceProgramThere())
        return {
          kind: "unavailable" as const,
          reason:
            "the voice program is not in this copy of the harness: it runs in the virtual environment of the project, and that is not there",
        };
      try {
        return { kind: "answered" as const, value: await voiceStatusAsked(appHome) };
      } catch (error) {
        if (error instanceof VoiceStatusError)
          return { kind: "unavailable" as const, reason: error.en };
        throw error;
      }
    },
    organsView: (language) => withKernel((door) => organsViewOf(env, appHome, door, language)),
    moveOrgan: (wish) => withKernel((door) => moveOrganOf(env, door, wish)),
    costsView: () =>
      withKernel(async (door) => (door.hasHome ? costsOf(await door.system()) : NO_COSTS)),
    linesOfChange: async (candidate_id, onlyNumbers = false) => {
      const known = onlyNumbers ? counted.get(candidate_id) : undefined;
      if (known !== undefined) return { kind: "answered", files: known };
      const found = await withKernel(async (door): Promise<SiteChangeLines | null> => {
        // The program's side reads the candidates and the store, as the terminal does.
        const system = await door.system();
        const proposal = await proposalOf(system, candidate_id);
        if (proposal === null) return null;
        try {
          const files = await filesOfChange(system, appHome, proposal);
          return { kind: "answered", files: files.map(fileOf) };
        } catch (error) {
          // A file of the store that is not what its manifest says: nothing of it is shown, and the answer says so.
          if (error instanceof RuntimeError && error.code === "ERR_LEARN_DRIFT")
            return {
              kind: "damaged",
              reason:
                "a file of this version is not what the store says it is, so no line of it is shown",
            };
          throw error;
        }
      });
      if (!onlyNumbers || found?.kind !== "answered") return found;
      const files = found.files.map(withoutLines);
      counted.set(candidate_id, files);
      const [oldest] = counted.keys();
      if (counted.size > MOST_COUNTED && oldest !== undefined) counted.delete(oldest);
      return { kind: "answered", files };
    },
    bundleOfChange: (candidate_id) =>
      withKernel((door) => bundleOf(env, appHome, door, candidate_id)),
    skills: () =>
      asked(program, async (client) =>
        skillsOf(await client.ask("skills", { project_root: root ?? "" })),
      ),
    changeSkill: async (skill, change) => {
      const person = memoryProgramOf(appHome, { asOwner: true });
      if (person === null) throw new NotAvailable(NOT_SET_UP);
      try {
        return change === "pin" || change === "unpin"
          ? await person.ask("pin_skill", { skill, pinned: change === "pin" })
          : await person.ask(`${change}_skill`, { skill });
      } finally {
        await person.close();
      }
    },
    senders: () => withKernel(sendersOf),
    addSender: ({ name, event, secret, replaces }) =>
      oneAtATime(() =>
        withKernel(async (kernel) => {
          const value = secret ?? newSecret();
          await setSender(kernel, { name, event, secret: value }, { replaces });
          return { name, event, path: `/hooks/${name}`, value: secret === null ? value : null };
        }),
      ),
    dropSender: (name) => oneAtATime(() => withKernel((kernel) => dropSender(kernel, name))),
    toolServers: () => toolServersOf(appHome, root),
    network: () => withKernel((kernel) => networkOf(appHome, root, kernel)),
    storage: () => storageOf(appHome),
    jobsView: (query) =>
      withKernel(async (kernel) => jobsViewOf(await ownerCall(kernel), query, new SystemClock())),
    daemonView: ({ language }) =>
      withKernel(async (kernel) => {
        const [system, owner] = [await kernel.system(), await kernel.owner()];
        return daemonViewOf({ system, owner, appHome }, language === "el" ? "el" : "en");
      }),
    proposeJob: (wish) =>
      withKernel(async (kernel) => proposeJobOf(await ownerCall(kernel), wish, new SystemClock())),
    saveJob: (wish) =>
      withKernel(async (kernel) => saveJobOf(await ownerCall(kernel), wish, new SystemClock())),
    resumeJob: (jobId) =>
      withKernel(async (kernel) => resumeJobOf(await ownerCall(kernel), jobId, new SystemClock())),
    addToolServer: ({ name, settings, replaces }) =>
      serversInTurn(() => setOwnServer(appHome, name, settings, { replaces })),
    dropToolServer: (name) => serversInTurn(() => dropOwnServer(appHome, name)),
    contextPolicies: () => withKernel((kernel) => policiesOf(kernel, root)),
  };
}

/** The skills as the program lists them. Another shape is refused with its reason, and never shown. */
function skillsOf(value: unknown): SiteSkills {
  if (isSkills(value)) return value;
  throw new RuntimeError("ERR_MEMORY_PROGRAM", "the memory answered skills in another form");
}

const isSkills = (value: unknown): value is SiteSkills =>
  typeof value === "object" &&
  value !== null &&
  "listing" in value &&
  typeof value.listing === "object" &&
  value.listing !== null &&
  "skills" in value &&
  Array.isArray(value.skills) &&
  "away" in value &&
  Array.isArray(value.away) &&
  "problems" in value &&
  Array.isArray(value.problems);

/** The owner's connection, as the cron package calls the kernel. */
async function ownerCall(kernel: KernelDoor): Promise<Call> {
  const client = await kernel.owner();
  return client.call.bind(client);
}

/** The table of the network as it stands now. The flags come from the kernel, and everything else from the files of the person. */
async function networkOf(
  appHome: string,
  root: string | null,
  kernel: KernelDoor,
): Promise<SiteNetwork> {
  const flags = await storedFlags(await kernel.system());
  const { servers } = await toolServersOf(appHome, root);
  return { rows: await networkNow(appHome, flags, servers) };
}

/** As a run finds them: the ones of the person first, and one of the project with the same name does not count. */
async function toolServersOf(appHome: string, root: string | null): Promise<SiteToolServers> {
  const own = await readOwn(appHome);
  const project = root === null ? null : await readProject(root);
  const names = new Set(own.servers.map(({ settings }) => settings.name));
  const isServerNote = ({ path }: { readonly path: string }) => /mcp\.json/.test(path);
  return {
    servers: [
      ...own.servers.map((server) => viewOf(server, "own", false)),
      ...(project?.servers ?? []).map((server) =>
        viewOf(server, "project", names.has(server.settings.name)),
      ),
    ],
    notes: [...own.notes, ...(project?.notes ?? [])].filter(isServerNote),
  };
}

function viewOf(
  { settings, path, without }: FoundServer,
  from: "own" | "project",
  is_hidden: boolean,
): SiteToolServer {
  const isProgram = settings.kind === "stdio";
  return {
    name: settings.name,
    kind: settings.kind,
    runs: isProgram ? [settings.command, ...(settings.args ?? [])].join(" ") : settings.url,
    variables: Object.keys((isProgram ? settings.env : settings.headers) ?? {}),
    ...{ from, path, is_hidden, without },
  };
}

/** Reading only, and no model server is asked. A profile names its exact version, so the page can say which one it was made for. */
async function policiesOf(kernel: KernelDoor, root: string | null): Promise<SitePolicies> {
  const system = await kernel.system();
  const { appHome } = kernel;
  const [models, stored, owner, project, shelf] = await Promise.all([
    readModels(appHome),
    storedProfiles(system),
    readProfiles("owner", appHome),
    root === null ? { profiles: [] } : readProfiles("project", join(root, BRAND.homeDir)),
    storedParts(system, appHome, null),
  ]);
  const all = [
    ...owner.profiles,
    ...project.profiles,
    ...stored.map((profile) => ({ profile, source: "stored" as const })),
  ];
  const ids = new Set([
    ...models.providers.flatMap((provider) => provider.models.map(({ id }) => id)),
    ...all.map(({ profile }) => profile.model_id),
  ]);
  const learned = async (modelId: string): Promise<SiteModelPolicies["learned"]> => {
    const artifact_id = policyId(modelId);
    try {
      const part = await shelf.read(artifact_id);
      if (part === null || part.sha256 === null) return null;
      return { artifact_id, sha256: part.sha256, ...numbersOf(policyIn(part.files)) };
    } catch (error) {
      return { artifact_id, problem: `it cannot be read (${codeOf(error)})` };
    }
  };
  return {
    order: ["owner", "project", "learned", "stored", "default"],
    default: numbersOf(policyOf(CAREFUL)),
    models: await Promise.all(
      [...ids].sort().map(async (model_id) => ({
        model_id,
        learned: await learned(model_id),
        profiles: all
          .filter(({ profile }) => profile.model_id === model_id)
          .map(({ profile, source }) => ({
            ...named(profile),
            source,
            ...numbersOf(policyOf(profile.settings)),
          })),
      })),
    ),
  };
}

const named = ({ profile_id, status, model_version }: ModelProfile) => ({
  profile_id,
  status,
  model_version,
});

const numbersOf = ({ trigger_ratio, procedural_allowance_tokens }: SitePolicy): SitePolicy => ({
  trigger_ratio,
  procedural_allowance_tokens,
});
