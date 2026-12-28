/**
 * One word in everything that can hold text: files of the project and of the person, notes, runs, sessions, spans, changes, jobs, devices
 * and what the kernel keeps beside them. A test that stores the word as a secret afterwards has it in the clear in every place, as it is
 * when somebody has typed a key into a chat and stores it only then.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SessionMessages } from "@harness/runtime";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { ruleId } from "../../src/parts/rules.ts";
import { Changes, learnedOf, RULE, ruleOf } from "./changes.ts";
import { type Workshop, writes } from "./workshop.ts";

/** The project of the notes. */
export const NOTES = "proj-memo";
export const TRACE = "trace-everywhere";
/** A turn with a snapshot that has the word in each of its parts. */
export const TURN = 60;
/** What finds the notes and the entries that have the word. */
export const FINDS = "αναζήτηση";

export interface Placed {
  readonly run_id: string;
  readonly session_id: string;
  /** Another session, with the word in its branch and in the name of its model. */
  readonly other: string;
  readonly project_id: string;
  /** The digest of a content that has the word in the middle, and one that is so long that it comes in parts. */
  readonly blob: string;
  /** Changes of the harness: one waits, one is promoted. */
  readonly candidate: { readonly id: string; readonly sha256: string };
  /** A part in use, for another model, whose file a person has edited by hand. */
  readonly edited: string;
  readonly job: string;
  /** The conversation in which a command has run in the background, with the word in it. */
  readonly session_of_job: string;
}

export async function putEverywhere(shop: Workshop, word: string): Promise<Placed> {
  const { system, owner, home } = shop.at;
  const file = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { mode: 0o600 });
  };
  const own = (path: string, content: string) => file(join(home, path), content);
  own("SOUL.md", `Να είσαι σύντομος. ${word}\n`);
  own(
    "config/mcp.json",
    JSON.stringify({ mcpServers: { mine: { command: "x", args: [`--label=${word}`] } } }),
  );
  // A rule that no command of the fixture meets.
  own(
    "config/rules.toml",
    `version = 1
policy_version = "1.0.0"
[[command]]
id = "by-hand"
decision = "ask"
prefix = ["no-such-program"]
reason = "for ${word}"
match = ["no-such-program x"]
not_match = ["ls"]
`,
  );
  // What the person has said about a folder.
  const strange = join(home, "..", "strange");
  file(join(strange, "package.json"), JSON.stringify({ scripts: { test: `echo ${word}` } }));
  const refused = await shop.cli(["folders", "refuse", strange]);
  if (refused.exit !== 0) throw new Error(`the folder has failed: ${refused.err}`);
  // Nobody can read this one, and the list names its folder.
  own(`hooks/${word}/hook.json`, "{}");
  file(
    shop.inProject(`.agents/skills/${word}/SKILL.md`),
    `---\nname: ${word}\ndescription: Μιλά για ${word}\n---\nΔιάβασε αργά το ${word}.\n`,
  );
  file(shop.inProject("by-hand.txt"), `by hand ${word}\n`);
  file(shop.inProject(`name-${word}.txt`), "a name\n");
  file(
    shop.inProject(".mcp.json"),
    JSON.stringify({ mcpServers: { [word]: { command: "/usr/bin/true", args: ["-l", word] } } }),
  );
  const note = (path: string, id: string, header = "") =>
    own(
      `memory/${path}`,
      `---\nid: note-${id}\nproject: ${NOTES}\norigin: user\nvalid_from: 2026-12-01T10:00:00.000Z\n${header}title: Τίτλος ${word}\n---\n${FINDS} ${word}\n`,
    );
  note("10_episodic/plain.md", "plain");
  note("20_semantic/waits.md", "waits");

  const helps = await shop.cli(["flags", "set", "tools.helper", "on"]);
  if (helps.exit !== 0) throw new Error(`the switch has failed: ${helps.err}`);
  await shop.modelSays([
    // Whoever works for a run is in its list with what it was asked.
    calls(call("h1", "helper"), args({ question: `Ξέρεις το ${word};` })),
    says(text(`Ναι, το ${word}.`)),
    writes("β.txt", `κλειδί=${word}\n`),
    // The list of the files that a run wrote has only their names.
    writes(`made-${word}.txt`, "a name\n", "c2"),
    says(text(`Έτοιμο, το κλειδί είναι ${word}.`)),
  ]);
  const said = await shop.cli(["run", `Γράψε το ${word}`, "--mode", "accept-edits", "--json"]);
  if (said.exit !== 0) throw new Error(`the run has failed: ${said.err}`);
  await shop.cli(["flags", "set", "tools.helper", "off"]);
  const { run_id } = said.json() as { run_id: string };
  const { project_id, session_id } = await system.call("run.get", { run_id });
  if (project_id === undefined) throw new Error("the run has no project");
  // What a person says in the moment in which a run ends: the run has not read it.
  await new SessionMessages(system, session_id).steer(run_id, `Και το ${word};`, "says-too-late");
  const session_of_job = await inBackground(shop, word);
  const models = JSON.parse(readFileSync(join(home, "config/models.json"), "utf8")) as {
    providers: object[];
  };
  models.providers.push({
    ...{ id: "other", dialect: "openai", base_url: `http://127.0.0.1:9/${word}` },
    models: [{ id: `model-${word}`, context_window: 8_000, max_output_tokens: 1_000 }],
  });
  shop.models(models);
  const hook = await shop.cli(["gateway", "hook", "forge", "--event", word, "--new-secret"]);
  if (hook.exit !== 0) throw new Error(`the sender has failed: ${hook.err}`);

  const other = await system.call("ledger.session_create", {
    ...{ surface: "studio", mode: "ask", model_profile: `profile-${word}`, project_id },
    git_branch: `branch-${word}`,
  });
  await system.call("ledger.append_entry", {
    ...{ session_id, turn_index: 50, role: "user", body: `${FINDS} ${word}`, project_id },
  });
  await system.call("ledger.save_turn_snapshot", {
    ...{ session_id, turn_index: TURN, model_id: "replay", tokenizer_profile_id: "replay" },
    ...{ context_budget: {}, messages_manifest: [{ text: word }] },
    ...{ hooks_executed: [{ says: word }], pinned_state: { goal: word } },
  });
  await system.call("ledger.write_span", {
    ...{ trace_id: TRACE, name: "harness.tool.exec", start_ns: 1, end_ns: 2, status: "ERROR" },
    // A name of a member can be the word as well, and two of them must not become one.
    attributes: { prompt: word, [word]: 1, [`${word}*`]: 2 },
    events: [{ name: `says ${word}`, offset_ns: 0, attributes: { says: `"${word}"\n` } }],
  });
  await system.call("ledger.record_telemetry", {
    ...{ origin_id: "user", session_hash: "a".repeat(64), model_id: "m", provider_id: "p" },
    ...{
      kind: "capability_gap",
      gap_signature: `gap-${word}`,
      artifact_versions: {},
      metadata: {},
    },
  });
  await system.call("ideas.add", { source_url: "https://example.com/x", summary: `idea ${word}` });
  await owner.call("flags.set", {
    ...{ flag_id: "probe.text", model_id: "*", proven_benefit: false },
    ...{ value: { kind: "text", value: word }, default_value: { kind: "text", value: "" } },
  });
  const { job_id } = await owner.call("cron.register", {
    ...{ name: `job ${word}`, trigger: { kind: "cron_expression", expression: "0 * * * *" } },
    ...{ timezone: "UTC", origin_kind: "human", blueprint_sha256: "0".repeat(64) },
    ...{ missed_run_policy: "skip", permissions: [], next_run_utc: "2027-12-23T10:00:00.000Z" },
  });
  const { sha256: blob } = await system.call("store.put_blob", {
    ...{ project_id, retention_class: "session" },
    data_hex: Buffer.from(`πριν ${word} μετά`).toString("hex"),
  });
  const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: false });
  await system.call("trust.device_pair", {
    ...{ invitation: invitation?.code ?? "", name: `phone ${word}` },
  });

  const changes = await Changes.in(shop);
  const id = "lesson-everywhere";
  const sha256 = await changes.propose(id, RULE, learnedOf(project_id, `Μη γράφεις ${word}`), word);
  const edited = ruleId("other-model");
  await changes.taught("lesson-edited", edited, ruleOf("Κράτα το μήνυμα μικρό"));
  const by = changes.liveFile(edited, "RULE.md");
  chmodSync(by, 0o644);
  writeFileSync(by, `${readFileSync(by, "utf8")}- και το ${word}\n`);
  // Last, because somebody who is away has not allowed the work above.
  await owner.call("kernel.away_mode_set", {
    until_utc: new Date(Date.now() + 3_600_000).toISOString(),
    reason: `away ${word}`,
  });
  return {
    run_id,
    session_id,
    other: other.session_id,
    project_id,
    blob,
    candidate: { id, sha256 },
    edited,
    job: job_id,
    session_of_job,
  };
}

/** A command that has run in the background and says the word. The rules let `echo` run without a question. */
async function inBackground(shop: Workshop, word: string): Promise<string> {
  await shop.modelSays([
    calls(call("c1", "bash"), args({ command: `echo ${word}`, background: true })),
    says(text("Τρέχει.")),
    // The model is asked once more only when the command ends after that answer.
    says(text("Τελείωσε.")),
  ]);
  const ended = await shop.cli(["run", "Τρέξε το", "-m", "accept-edits", "--wait-minutes", "1"]);
  const [job] = await shop.at.system.call("jobs.list", { limit: 1 });
  if (ended.exit !== 0 || job === undefined)
    throw new Error(
      `no command has run in the background (${ended.exit}): ${ended.out}${ended.err}`,
    );
  return job.session_id;
}
