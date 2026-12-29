/**
 * No row of the table shows a stored secret (plan Appendix B "Redaction"). One word is put into everything that can hold text, and
 * every row that reads is asked twice: once before the word is stored as a secret and once after it. So it is seen that the word was in the
 * answer, that it is not there any more, and that everything else, the IDs, digests, revisions and cursors that a page sends back, is still
 * the same. Every row that changes something gets the word in what it is told. A new row fails here until it stands in this file.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { momentsAfter, type Trigger, Zone } from "@harness/cron";
import { VOICE_FLAGS } from "@harness/gateways";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE } from "../../../bff/src/table.ts";
import { Phone, typeWords } from "../../../bff/test/support/home.ts";
import type { Answer } from "../../../bff/test/support/web.ts";
import { dataOf, send } from "../../../bff/test/support/web.ts";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { writePng } from "../../../tools/src/files/picture/png.ts";
import { NIGHT } from "../support/changes.ts";
import { FINDS, NOTES, type Placed, putEverywhere, TRACE, TURN } from "../support/everywhere.ts";
import { type PageInside, pageInside } from "../support/page-inside.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

// It fits into a name, an ID, a branch, an event and a file, so every one of them can have it.
const WORD = "korydallos_7741_amvrosia_93";
const SPEECH = fileURLToPath(
  new URL("../../../gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
/** So often the page looks when it waits for a run. */
const SLOWLY = { timeout: 60_000, interval: 500 };

let shop: Workshop;
let page: PageInside;
let placed: Placed;
let commands = 0;
const command_id = () => `cmd-secrets-${++commands}`;
const base64 = (value: string) => Buffer.from(value, "base64").toString("utf8");

type Json = null | boolean | number | string | Json[] | { [name: string]: Json };
const json = ({ text }: Answer): Json => (text === "" ? null : (JSON.parse(text) as Json));

/** A read of a row: where it is asked, and whether the word is in its answer before it is a secret. */
interface Read {
  readonly at: readonly string[];
  readonly shows: boolean;
  /** Members that are another thing each time, such as the time now. */
  readonly moves?: readonly string[];
}
const shows = (...at: string[]): Read => ({ at, shows: true });
/** The word gets into no answer of this row, or not here. The reason says why. */
const never = (_because: string, ...at: string[]): Read => ({ at, shows: false });

/** For a row that has no answer yet, and for no other one: a test below looks at that. */
const notBuilt = () => "it is not built, and says so";

const READS: Readonly<Record<string, () => Read | string>> = {
  "/health": () => never("what this program is", "/health"),
  // The free room of the disk is one of them, and other programs change it between the two questions.
  "/doctor": () => ({
    ...never("states of this computer", "/doctor"),
    moves: ["detail", "says"],
  }),
  "/auth/session": () => never("the session and the name of the folder", "/auth/session"),
  "/devices": () => shows("/devices"),
  "/voice": () =>
    never(
      "the engines of the voice program, their names and what is missing, and no word of the person",
      "/voice",
    ),
  "/away": () => shows("/away"),
  "/killswitch": () => never("two switches", "/killswitch"),
  "/runs": () => shows("/runs"),
  "/runs/:id": () => ({ ...shows(`/runs/${placed.run_id}`), moves: ["now"] }),
  "/runs/:id/events": () => "a stream: secret-streams.test.ts",
  "/runs/:id/receipt": () => never("digests, numbers", `/runs/${placed.run_id}/receipt`),
  "/runs/:id/costs": () =>
    never("numbers, and why each model was chosen", `/runs/${placed.run_id}/costs`),
  "/runs/:id/agents": () => shows(`/runs/${placed.run_id}/agents`),
  "/runs/:id/unread": () => shows(`/runs/${placed.run_id}/unread`),
  "/sessions": () => shows("/sessions", "/sessions?limit=1"),
  "/sessions/:id": () => shows(`/sessions/${placed.other}`),
  "/sessions/:id/events": () => "a stream: secret-streams.test.ts",
  // Files that a person has changed are named, because they would not come along.
  "/sessions/:id/fork": () => shows(`/sessions/${placed.session_id}/fork?turn=1`),
  "/approvals": () => "a question has a life of minutes: the test of the questions below",
  "/approvals/:id/always": () =>
    "a question has a life of minutes: the test of the questions below",
  "/approvals/:id/change": () => "a question about a change: phone-changes.test.ts",
  "/approvals/:id/files": () => "a question has a life of minutes: the test of the questions below",
  "/sessions/:id/snapshots": () =>
    never("IDs, digests and times", `/sessions/${placed.session_id}/snapshots`),
  "/sessions/:id/snapshots/:turn": () => shows(`/sessions/${placed.session_id}/snapshots/${TURN}`),
  "/blobs/:sha256": () => shows(`/blobs/${placed.blob}?run=${placed.run_id}`),
  "/evolve/queue": () => shows("/evolve/queue", "/evolve/queue?status=awaiting_approval"),
  "/evolve/candidates/:id": () =>
    never("a gate has not decided yet", `/evolve/candidates/${placed.candidate.id}`),
  "/evolve/candidates/:id/change": () => shows(`/evolve/candidates/${placed.candidate.id}/change`),
  "/evolve/candidates/:id/bundle": () => "a folder that the engine writes: change-bundle.test.ts",
  "/evolve/edits/:artifactId": () => shows(`/evolve/edits/${placed.edited}`),
  "/ability": () => never("the limits of this computer", "/ability"),
  "/ability/levels": () => shows("/ability/levels"),
  "/brake": () => never("numbers of changes, and no model that has any", "/brake"),
  "/restore/preview": () => never("IDs, digests and times", "/restore/preview"),
  "/costs": () => shows("/costs"),
  "/record-numbers": () => never("numbers of the runs and changes", "/record-numbers"),
  "/evolve/gaps": () => shows("/evolve/gaps?since=2026-01-01T00:00:00.000Z"),
  "/organs": () => never("parts with an ID and digests", "/organs"),
  "/skills": () => shows("/skills"),
  "/hooks": () => shows("/hooks"),
  "/permissions": () => shows("/permissions"),
  "/folder": () => shows("/folder"),
  "/context-policies": () => shows("/context-policies"),
  "/soul": () => shows("/soul"),
  "/tokenizer/status": () => never("numbers for a model", "/tokenizer/status"),
  "/providers": () => shows("/providers"),
  "/providers/models": () => shows("/providers/models"),
  "/providers/answering": () =>
    "it asks ports of other programs: first.test.ts asks some of its own",
  "/first-guide": () => never("whether it was seen", "/first-guide"),
  "/mcp": () => shows("/mcp"),
  "/webhooks": () => shows("/webhooks"),
  "/memory/search": () =>
    shows(`/memory/search?project_id=${NOTES}&q=${encodeURIComponent(FINDS)}`),
  "/memory/galaxy": () => shows(`/memory/galaxy?project_id=${NOTES}`),
  "/memory/note": () => shows(`/memory/note?project_id=${NOTES}&path=10_episodic/plain.md`),
  "/memory/probation": () => shows(`/memory/probation?project_id=${NOTES}`),
  "/budget": () => never("numbers of the limits and the name of their file", "/budget"),
  "/network": () => never("the table of the product, with the switches that are on", "/network"),
  "/storage": () => ({
    ...never(
      "the names and sizes of the folders of the home, and the name of the newest copy",
      "/storage",
    ),
    moves: ["bytes"],
  }),
  "/cron": () => shows("/cron"),
  "/cron/view": () => shows("/cron/view"),
  "/daemon": () => shows("/daemon"),
  "/gateways/whatsapp/status": () =>
    never("whether each part of the channel is there, and no number", "/gateways/whatsapp/status"),
  "/traces": () => never("the names of the spans are fixed", "/traces"),
  "/traces/:traceId": () => shows(`/traces/${TRACE}`),
  // The page of a phone reads the names of the next jobs in it.
  "/mobile/status": () => ({
    ...shows("/mobile/status"),
    moves: ["memory_free_percent", "gpu_busy_percent"],
  }),
  // Whoever is away can say why, and the numbers are those of this moment.
  "/hardware/status": () => ({
    ...shows("/hardware/status"),
    moves: [
      ...["memory", "memory_free_percent", "load_per_core", "gpu_busy_percent", "battery_percent"],
      // The moment of the look at the models: one look serves every question of two seconds.
      ...["power", "heat", "free_bytes", "read_at"],
    ],
  }),
  "/arena/runs": () => never("no arena has run here", "/arena/runs"),
  // Nothing has this name, and the refusal repeats the name.
  "/arena/runs/:id": () => shows(`/arena/runs/${WORD}`),
  "/flags": () => shows("/flags"),
  "/profiles": () => never("numbers for a model", "/profiles"),
  "/evolve/economics": () => ({
    ...shows("/evolve/economics"),
    moves: ["from_utc", "to_utc"],
  }),
  "/ideas": () => shows("/ideas"),
  "/sessions/search": () => shows(`/sessions/search?q=${encodeURIComponent(FINDS)}`),
  "/jobs": () => shows("/jobs", `/jobs?session=${placed.session_of_job}&limit=1`),
  "/autopromote": () => never("a switch", "/autopromote"),
  "/files/tree": () => shows("/files/tree"),
  "/files/content": () =>
    shows("/files/content?path=by-hand.txt", `/files/content?path=${encodeURIComponent("β.txt")}`),
  "/files/preview/:id": () => "an address is good for one look: the previews below",
  "/files/diff": () => shows(`/files/diff?run=${placed.run_id}`),
  "/files/order": () => shows(`/files/order?run=${placed.run_id}`),
  "/files/made": () => shows(`/files/made?run=${placed.run_id}`),
  "/capabilities": () => never("the rows of the table", "/capabilities"),
};
/** Not JSON, and below the version. */
const ELSEWHERE = new Set(["/metrics"]);

const short = (path: string) => path.replace("/api/v1", "");
const rows = (isRead: boolean) =>
  TABLE.filter(({ method, path }) => (method === "GET") === isRead && !ELSEWHERE.has(path));

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  await shop.scene([says(text("Έτοιμο."))]);
  placed = await putEverywhere(shop, WORD);
  // stands in: the speech program that the owner installs. It hears the word.
  const APP_VOICE_PROGRAM = JSON.stringify({
    command: [process.execPath, SPEECH],
    env: { STAND_IN_TEXT: `Πες το ${WORD}`, STAND_IN_LANGUAGE: "el" },
  });
  page = await pageInside(shop, { env: { APP_VOICE_PROGRAM } });
}, 300_000);
afterAll(async () => {
  await page.close();
  await closeReplays();
  await shop.close();
});

/** Every text of an answer with its place. The place counts the members, because a name can have the word as well. */
function textsOf(value: Json, at = "", name = ""): { at: string; name: string; text: string }[] {
  if (Array.isArray(value)) return value.flatMap((one, n) => textsOf(one, `${at}/${n}`, name));
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([key, one], n) => [
      { at: `${at}/${n}#`, name: key, text: key },
      ...textsOf(one, `${at}/${n}`, key),
    ]);
  return [{ at, name, text: name === "data_base64" ? base64(String(value)) : String(value) }];
}
const isIn = (answer: Answer): boolean =>
  answer.text.includes(WORD) || textsOf(json(answer)).some(({ text }) => text.includes(WORD));

it("a row is left out as not built only while it is not built", () => {
  const all = { ...READS, ...CHANGES } as Readonly<Record<string, () => unknown>>;
  const wrong = [...rows(true), ...rows(false)].filter(({ method, path, missing }) => {
    const wish = all[method === "GET" ? short(path) : `${method} ${short(path)}`];
    return (wish === notBuilt) !== (missing !== null);
  });
  expect(wrong.map(({ method, path }) => `${method} ${path}`)).toEqual([]);
});

describe("every row that reads", () => {
  it("stands in the list", () => {
    expect(Object.keys(READS).sort()).toEqual(
      rows(true)
        .map(({ path }) => short(path))
        .sort(),
    );
  });

  it("shows the word while it is a word, and not when it is a secret. The rest stays as it is", async () => {
    const ask = async () => {
      const found = new Map<string, Answer>();
      for (const row of Object.values(READS)) {
        const read = row();
        if (typeof read === "string") continue;
        for (const at of read.at) found.set(at, await page.owner.get(at));
      }
      return found;
    };
    // Nobody works on the open runs of the fixture. The kernel says so after a while, and that must not be between the two questions.
    const atWork = async () =>
      (await page.owner.read<{ runs: { is_lost: boolean }[] }>("/runs?open=true")).runs.filter(
        ({ is_lost }) => !is_lost,
      );
    await expect.poll(atWork).toEqual([]);
    // The first question makes the index of the project, which is a file more. That must not be between the two questions either.
    await page.owner.get(`/files/order?run=${placed.run_id}`);
    const before = await ask();
    await shop.at.owner.call("trust.secret_set", { name: "probe", value: WORD });
    const after = await ask();

    const faults: string[] = [];
    for (const [path, row] of Object.entries(READS)) {
      const read = row();
      if (typeof read === "string") continue;
      const answers = read.at.map((at) => [at, before.get(at), after.get(at)] as const);
      const had = answers.some(([, first]) => first !== undefined && isIn(first));
      if (had !== read.shows) faults.push(`${path}: the word ${had ? "is" : "is not"} in it`);
      for (const [at, first, second] of answers) {
        if (first === undefined || second === undefined) throw new Error("it was not asked");
        if (first.status !== second.status) faults.push(`${at}: ${first.status} ${second.text}`);
        if (isIn(second)) faults.push(`${at}: the secret is in it`);
        const [old, now] = [textsOf(json(first)), textsOf(json(second))];
        if (old.length !== now.length) faults.push(`${at}: ${old.length} texts, now ${now.length}`);
        for (const [n, one] of old.entries()) {
          const other = now[n];
          const isSame = other?.text === one.text && other.at === one.at;
          const mayMove = one.name === "redacted" || (read.moves ?? []).includes(one.name);
          if (!isSame && !one.text.includes(WORD) && !mayMove)
            faults.push(`${at} ${one.at} ${one.name}: ${one.text} is now ${other?.text}`);
          if (one.text.includes(WORD) && !/\*{3}/.test(other?.text ?? ""))
            faults.push(`${at} ${one.name}: nothing says that something is hidden`);
        }
      }
    }
    expect(faults).toEqual([]);
  }, 120_000);

  it("and the numbers for a monitor have no text at all", async () => {
    const { text: said, status } = await send(page.server, "GET", "/metrics");
    expect(status).toBe(200);
    expect(said).not.toContain(WORD);
  });
});

/** What a row is told, with the word in every text that it takes, and the state that it answers with. */
interface Wish {
  readonly at: string;
  readonly body?: object;
  readonly status: number;
  /** The answer repeats a text that had the word. */
  readonly repeats?: boolean;
}
const NOBODY = "0".repeat(64);
interface Setup {
  readonly revision: string;
  readonly default: string | null;
  readonly providers: readonly { readonly id: string; readonly models: readonly object[] }[];
}
const withoutPrice = (model: object) => ({ ...model, priced: undefined });
const revision = async (path: string) =>
  (await page.owner.read<{ revision: string | null }>(path)).revision;
/** A note of the fixture as the page reads it: its ID and the digest of its text, which a change has to repeat. */
const memoryNote = async (rel: string) =>
  (
    await page.owner.read<{ note: { note_id: string; content_sha256: string } }>(
      `/memory/note?project_id=${NOTES}&path=${rel}`,
    )
  ).note;

/** A run that began before would take the words that the model says to the next one. */
async function othersEnd(): Promise<void> {
  const works = async () => {
    const { runs } = await page.owner.read<{ runs: { run_id: string }[] }>("/runs?open=true");
    return runs.map(({ run_id }) => run_id).filter((id) => id !== NIGHT);
  };
  await expect.poll(works, SLOWLY).toEqual([]);
}

const CHANGES: Readonly<Record<string, () => Wish | string | Promise<Wish>>> = {
  "POST /auth/session": () => ({ at: "/auth/session", body: { code: WORD }, status: 401 }),
  "POST /auth/ws-ticket": () => ({ at: "/auth/ws-ticket", body: {}, status: 201 }),
  "DELETE /auth/session": () => "it ends the session, so it is asked last",
  "POST /devices/pair": () => ({ at: "/devices/pair", body: {}, status: 201 }),
  "POST /devices/pair/redeem": () => "the home listener has it: the phone below",
  "DELETE /devices/:id": () => ({ at: `/devices/${WORD}`, status: 404 }),
  "POST /away": () => ({
    at: "/away",
    body: {
      ...{ enabled: true, reason: `away ${WORD}` },
      until_utc: new Date(Date.now() + 3_600_000).toISOString(),
    },
    ...{ status: 200, repeats: true },
  }),
  "PUT /killswitch": () => ({
    ...{ at: "/killswitch", body: { evolution_enabled: true, growth_enabled: true }, status: 200 },
  }),
  "POST /runs": async () => {
    await shop.modelSays([says(text(`Το ${WORD}.`))]);
    return { at: "/runs", body: { goal: `Τι είναι το ${WORD};`, mode: "plan" }, status: 201 };
  },
  "POST /runs/:id/cancel": () => ({
    at: `/runs/${placed.run_id}/cancel`,
    ...{ body: { expected_revision: 1, reason: WORD }, status: 409 },
  }),
  "POST /runs/:id/resume": () => ({
    ...{ at: `/runs/${placed.run_id}/resume`, body: { expected_revision: 1 }, status: 409 },
  }),
  "POST /runs/:id/reconcile": () => ({
    at: `/runs/${placed.run_id}/reconcile`,
    ...{ body: { expected_revision: 1, effect_id: WORD }, status: 409 },
  }),
  "POST /runs/:id/unread/forget": () => ({
    at: `/runs/${placed.run_id}/unread/forget`,
    ...{ body: { message_id: WORD }, status: 200 },
  }),
  "POST /soul/count": () => ({
    at: "/soul/count",
    body: { text: `<p>${WORD}</p>` },
    status: 200,
  }),
  "POST /files/preview": () => ({
    at: "/files/preview",
    body: { kind: "html", text: `<p>${WORD}</p>`, theme: "dark", language: "el" },
    status: 201,
  }),
  "POST /sessions": () => ({
    at: "/sessions",
    body: { project_id: placed.project_id, mode: "ask", model_profile: `profile-${WORD}` },
    ...{ status: 201, repeats: true },
  }),
  // The name is the person's own, given at the computer: a plain word here, so the answer only says the name that was kept.
  "PUT /sessions/:id/name": () => ({
    at: `/sessions/${placed.session_id}/name`,
    body: { name: "Ταξίδι" },
    status: 200,
  }),
  "POST /sessions/:id/messages": async () => {
    await othersEnd();
    await shop.modelSays([says(text(`Πάλι ${WORD}.`))]);
    return {
      ...{ at: `/sessions/${placed.session_id}/messages`, body: { text: `Και το ${WORD};` } },
      status: 201,
    };
  },
  "POST /sessions/:id/compact": () => ({
    ...{ at: `/sessions/${WORD}/compact`, status: 404, repeats: true },
  }),
  "POST /sessions/:id/cancel": () => ({
    at: `/sessions/${WORD}/cancel`,
    ...{ body: { expected_revision: 1, reason: WORD }, status: 404, repeats: true },
  }),
  "POST /sessions/:id/steer": () => ({
    ...{ at: `/sessions/${WORD}/steer`, body: { text: WORD }, status: 404, repeats: true },
  }),
  // The run that waits for an answer holds the project, so no files are taken out of it. The look at the fork names them (above).
  "POST /sessions/:id/fork": () => ({
    at: `/sessions/${placed.session_id}/fork`,
    ...{ body: { turn: 1, files: true }, status: 409 },
  }),
  "POST /approvals/:id/approve": () => ({
    at: `/approvals/${WORD}/approve`,
    ...{ body: { expected_revision: 1, payload_sha256: NOBODY }, status: 409 },
  }),
  "POST /approvals/:id/always": () => ({
    at: `/approvals/${WORD}/always`,
    body: { expected_revision: 1, payload_sha256: NOBODY, rule_sha256: NOBODY },
    status: 409,
  }),
  "POST /approvals/:id/deny": () => ({
    at: `/approvals/${WORD}/deny`,
    ...{ body: { expected_revision: 1, payload_sha256: NOBODY }, status: 409 },
  }),
  "POST /evolve/candidates/:id/approve": () => ({
    at: `/evolve/candidates/${WORD}/approve`,
    ...{ body: { candidate_sha256: NOBODY }, status: 404, repeats: true },
  }),
  "POST /evolve/candidates/:id/reject": () => ({
    ...{ at: `/evolve/candidates/${placed.candidate.id}/reject`, body: { reason: WORD } },
    ...{ status: 200, repeats: true },
  }),
  "POST /evolve/rollback/:artifactId": () => ({
    at: `/evolve/rollback/${WORD}`,
    ...{ body: { reason: WORD, candidate_sha256: NOBODY }, status: 409 },
  }),
  // The engine asks no model here, because nobody has measured the one of this home.
  "POST /evolve/grow": () => ({
    ...{ at: "/evolve/grow", body: { capability: WORD }, status: 202, repeats: true },
  }),
  "POST /evolve/go-on": () => ({ at: "/evolve/go-on", body: { began_at: WORD }, status: 409 }),
  "POST /brake/release": () => ({
    ...{ at: "/brake/release", body: { provider_id: WORD, model_id: WORD }, status: 200 },
  }),
  "POST /restore": async () => {
    const { live_sha256 } = await page.owner.read<{ live_sha256: string }>("/restore/preview");
    return { at: "/restore", body: { state_id: WORD, live_sha256 }, status: 409 };
  },
  ...Object.fromEntries(
    ["enable", "disable", "archive", "restore"].map((act) => [
      `POST /organs/:id/${act}`,
      () => ({ at: `/organs/organ.${WORD}/${act}`, status: 404 }),
    ]),
  ),
  ...Object.fromEntries(
    ["pin", "unpin", "archive", "restore"].map((act) => [
      `POST /skills/:id/${act}`,
      () => ({ at: `/skills/skill.${WORD}/${act}`, status: 404, repeats: true }),
    ]),
  ),
  "PUT /soul": async () => ({
    at: "/soul",
    body: { expected_revision: await revision("/soul"), text: `Νέο πρόσωπο, ${WORD}\n` },
    ...{ status: 200, repeats: true },
  }),
  // The answer names the model that was asked for.
  "POST /tokenizer/calibrate": () => ({
    ...{ at: "/tokenizer/calibrate", body: { provider_id: "replay", model_id: WORD } },
    ...{ status: 200, repeats: true },
  }),
  "PUT /providers": async () => {
    const now = await page.owner.read<Setup>("/providers");
    const [played] = now.providers.filter(({ id }) => id === "replay");
    return {
      at: "/providers",
      body: {
        ...{ expected_revision: now.revision, default: now.default },
        providers: [
          { ...played, key: undefined, secret: null, models: played?.models.map(withoutPrice) },
          {
            ...{ id: "other", dialect: "openai", base_url: `http://127.0.0.1:9/${WORD}` },
            secret: null,
            models: [{ id: `new-${WORD}`, context_window: null, max_output_tokens: null }],
          },
        ],
      },
      ...{ status: 200, repeats: true },
    };
  },
  // The project has a server of its own, and its command has the word.
  "POST /folder": async () => {
    const { asks } = await page.owner.read<{ asks: { sha256: string } | null }>("/folder");
    const body = { sha256: asks?.sha256, answer: "no" };
    return { at: "/folder", body, status: 200, repeats: true };
  },
  "POST /first-guide": () => ({ at: "/first-guide", body: {}, status: 200 }),
  "POST /secrets": () => ({
    ...{ at: "/secrets", body: { name: "second", value: `${WORD}_second` }, status: 200 },
  }),
  "DELETE /secrets/:name": () => ({ at: "/secrets/second", status: 200 }),
  "POST /mcp": () => ({
    at: "/mcp",
    body: { name: "made", settings: { command: "x", args: [`--label=${WORD}`] } },
    ...{ status: 201, repeats: true },
  }),
  "DELETE /mcp": () => ({ at: "/mcp", body: { name: "made" }, status: 200, repeats: true }),
  "POST /webhooks": () => ({
    ...{ at: "/webhooks", body: { name: "made", event: WORD }, status: 201, repeats: true },
  }),
  "DELETE /webhooks": () => ({
    ...{ at: "/webhooks", body: { name: "made" }, status: 200, repeats: true },
  }),
  "POST /memory/probation/:id/approve": () => ({
    ...{ at: `/memory/probation/${WORD}/approve`, body: { content_sha256: NOBODY }, status: 404 },
    repeats: true,
  }),
  "POST /memory/probation/:id/reject": () => ({
    at: `/memory/probation/${WORD}/reject`,
    ...{ body: { content_sha256: NOBODY, reason: WORD }, status: 404, repeats: true },
  }),
  // The word goes into the title and the body of a corrected note. The answer of a forgotten note names its ID and what goes, not its text.
  "POST /memory/notes/:id/correct": async () => {
    const note = await memoryNote("10_episodic/plain.md");
    return {
      at: `/memory/notes/${note.note_id}/correct`,
      body: {
        content_sha256: note.content_sha256,
        layer: "10_episodic",
        title: `Διόρθωση ${WORD}`,
        body: `Διορθωμένο ${WORD}\n`,
        tags: ["διόρθωση"],
      },
      status: 200,
      repeats: true,
    };
  },
  "POST /memory/notes/:id/forget": async () => {
    const note = await memoryNote("20_semantic/waits.md");
    return {
      at: `/memory/notes/${note.note_id}/forget`,
      body: { content_sha256: note.content_sha256 },
      status: 200,
    };
  },
  "POST /memory/rebuild": () => ({ at: "/memory/rebuild", body: {}, status: 200 }),
  // An off, so that no test keeps this computer awake. The press has no words of anybody in it.
  "POST /mobile/away": () => ({ at: "/mobile/away", body: { enabled: false }, status: 200 }),
  "POST /cron": () => ({
    at: "/cron",
    body: {
      ...{ name: `second ${WORD}`, trigger: { kind: "cron_expression", expression: "0 * * * *" } },
      ...{ timezone: "UTC", origin_kind: "human", blueprint_sha256: NOBODY, permissions: [] },
      ...{ missed_run_policy: "skip", next_run_utc: "2027-12-23T10:00:00.000Z" },
    },
    ...{ status: 201, repeats: true },
  }),
  // A new job: its name is shown on the page, and the moments it was shown are the ones that the server finds now.
  "POST /cron/new": () => {
    const zone = new Zone("UTC");
    const trigger = { kind: "cron_expression", expression: "0 9 * * *" } as Trigger;
    const moments: string[] = [];
    for (const moment of momentsAfter(trigger, zone, Date.now())) {
      moments.push(new Date(moment).toISOString());
      if (moments.length === 3) break;
    }
    return {
      at: "/cron/new",
      body: {
        name: `new ${WORD}`,
        when: "every day at 9",
        text: "a reminder",
        timezone: "UTC",
        shown: moments.join(","),
      },
      status: 201,
      repeats: true,
    };
  },
  // A proposal stores nothing: a secret in its words reaches no read, because no read has the proposal.
  "POST /cron/proposals": () => ({
    at: "/cron/proposals",
    body: { name: `proposal ${WORD}`, when: "every day at 9", text: "a reminder", timezone: "UTC" },
    status: 200,
    repeats: true,
  }),
  "POST /cron/:id/trigger": () => ({
    ...{ at: `/cron/${placed.job}/trigger`, status: 200, repeats: true },
  }),
  "POST /cron/:id/pause": () => ({
    ...{ at: `/cron/${placed.job}/pause`, status: 200, repeats: true },
  }),
  "POST /cron/:id/resume": () => ({
    ...{ at: `/cron/${placed.job}/resume`, status: 200, repeats: true },
  }),
  // The channel is off, so nothing begins.
  "POST /gateways/whatsapp/pair": () => ({ at: "/gateways/whatsapp/pair", status: 409 }),
  // A picture has no words, and the answer has only its size and its ID.
  "POST /pictures": () => {
    shop.sees(2_000);
    const picture = writePng({ width: 4, height: 3, data: new Uint8Array(48).fill(9) });
    const body = { picture: Buffer.from(picture).toString("base64") };
    return { at: "/pictures", body, status: 201 };
  },
  // The program hears the word in the recording.
  "POST /voice/transcribe": async () => {
    await shop.at.owner.call("flags.set", {
      ...{ flag_id: VOICE_FLAGS.hear.flag_id, model_id: "*", proven_benefit: false },
      ...{
        value: { kind: "switch", value: true },
        default_value: { kind: "switch", value: false },
      },
    });
    const sound = Buffer.from("any sound").toString("base64");
    return { at: "/voice/transcribe", body: { sound }, status: 200, repeats: true };
  },
  "POST /voice/speak": () => "a sound of the words that the page has sent: channels-site.test.ts",
  "PUT /flags": () => ({
    at: "/flags",
    body: {
      ...{ flag_id: "probe.second", model_id: "*", proven_benefit: false },
      ...{ value: { kind: "text", value: WORD }, default_value: { kind: "text", value: "" } },
    },
    ...{ status: 200, repeats: true },
  }),
  "PUT /autopromote": () => ({ at: "/autopromote", body: { enabled: false }, status: 200 }),
};

describe("every row that changes something", () => {
  const all = rows(false).map(({ method, path, command }) => ({
    ...{ key: `${method} ${short(path)}`, method, command },
  }));
  it("stands in the list", () => {
    expect(Object.keys(CHANGES).sort()).toEqual(all.map(({ key }) => key).sort());
  });

  it.each(all)(
    "$key does not say the word again",
    async ({ key, method, command }) => {
      const wish = await CHANGES[key]?.();
      if (wish === undefined || typeof wish === "string") return;
      const body = { ...wish.body, ...(command ? { command_id: command_id() } : {}) };
      const answer = await page.owner.change(method, wish.at, body);
      expect(answer.status, answer.text).toBe(wish.status);
      expect(isIn(answer), answer.text).toBe(false);
      expect(answer.text.includes("***"), answer.text).toBe(wish.repeats === true);
    },
    90_000,
  );

  it("a phone whose name has it comes in, and its token works", async () => {
    const { words } = dataOf<{ words: string }>(await page.owner.post("/devices/pair"));
    const paired = await typeWords(page.server, page.certificate, words, `phone ${WORD}`);
    expect(paired.status, paired.text).toBe(201);
    expect(paired.text).toContain("phone ***");
    expect(isIn(paired)).toBe(false);
    const phone = new Phone(page.server, page.certificate, paired);
    const sessions = await phone.ask("GET", "/sessions");
    expect([sessions.status, isIn(sessions)]).toEqual([200, false]);
    expect(sessions.text).toContain("***");
  });

  it("what is shown once is shown as it is: the secret of a new sender", async () => {
    const wish = { command_id: command_id(), name: "once", event: "push" };
    const { value } = dataOf<{ value: string }>(await page.owner.post("/webhooks", wish));
    expect(value).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect((await page.owner.get("/webhooks")).text).not.toContain(value);
  });
});

describe("a preview", () => {
  it("has the stars in the place of the word, whoever has sent it", async () => {
    const text = `# Το ${WORD}\n\n[x](https://example.com/${WORD})`;
    const wish = { kind: "markdown", text, theme: "light", language: "en" };
    const { path } = dataOf<{ path: string }>(await page.owner.post("/files/preview", wish));
    const { status, text: shown } = await send(page.server, "GET", path, {
      ...{ cookie: page.owner.cookie, "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe" },
    });
    expect(status).toBe(200);
    expect(shown).toContain("# Το ***");
    expect(shown).not.toContain(WORD);
  });
});

describe("a question about a command", () => {
  it("hides a word that has become a secret since, and the yes to what is shown is the yes to that command", async () => {
    // The kernel runs no command with a stored secret in it, so this one is stored only when the question waits.
    const later = "melpomeni_5521_thaleia_08";
    await othersEnd();
    // Whoever is away is asked nothing.
    await page.owner.post("/away", { command_id: command_id(), enabled: false });
    await shop.modelSays([bash(`touch ${later}`), says(text("Έτοιμο."))]);
    const wish = { command_id: command_id(), goal: "Πες το", mode: "ask" };
    const begun = await page.owner.post("/runs", wish);
    expect(begun.status, begun.text).toBe(201);
    type Listed = {
      questions: { approval_id: string; decision_revision: number; payload_sha256: string }[];
    };
    const list = () => page.owner.get("/approvals");
    await expect.poll(async () => (await list()).text, SLOWLY).toContain(later);
    const before = dataOf<Listed>(await list()).questions[0];
    await shop.at.owner.call("trust.secret_set", { name: "later", value: later });
    const seen = await list();
    expect(seen.text).toContain("***");
    expect(seen.text).not.toContain(later);
    const [question] = dataOf<Listed>(seen).questions;
    expect(question?.payload_sha256).toBe(before?.payload_sha256);
    const yes = await page.owner.post(`/approvals/${question?.approval_id}/approve`, {
      command_id: command_id(),
      expected_revision: question?.decision_revision,
      payload_sha256: question?.payload_sha256,
    });
    expect(yes.status, yes.text).toBe(200);
    expect(yes.text).not.toContain(later);
    await othersEnd();
  }, 120_000);
});

describe("a question about a change of files", () => {
  it("hides a word that has become a secret since, in the name of the file and in its lines, and can be answered", async () => {
    const later = "kalliopi_3308_polymnia_41";
    await othersEnd();
    await page.owner.post("/away", { command_id: command_id(), enabled: false });
    await shop.modelSays([writes(`${later}.txt`, `Το ${later} εδώ\n`), says(text("Έτοιμο."))]);
    const wish = { command_id: command_id(), goal: "Γράψε το", mode: "ask" };
    const begun = await page.owner.post("/runs", wish);
    expect(begun.status, begun.text).toBe(201);
    type Listed = {
      questions: { approval_id: string; decision_revision: number; payload_sha256: string }[];
    };
    const list = () => page.owner.get("/approvals");
    await expect.poll(async () => (await list()).text, SLOWLY).toContain(later);
    const [question] = dataOf<Listed>(await list()).questions;
    const at = `/approvals/${question?.approval_id}`;
    const before = await page.owner.get(`${at}/files`);
    expect([before.status, before.text.includes(`Το ${later} εδώ`)]).toEqual([200, true]);
    await shop.at.owner.call("trust.secret_set", { name: "line", value: later });
    for (const answer of [await list(), await page.owner.get(`${at}/files`)]) {
      expect([answer.status, answer.text.includes(later)], answer.text).toEqual([200, false]);
      expect(answer.text).toContain("***");
    }
    const no = await page.owner.post(`${at}/deny`, {
      command_id: command_id(),
      expected_revision: question?.decision_revision,
      payload_sha256: question?.payload_sha256,
    });
    expect([no.status, no.text.includes(later)], no.text).toEqual([200, false]);
    await othersEnd();
  }, 120_000);
});

describe("a yes to all commands like one", () => {
  it("is not there when a part of the command has become a secret since, and no file gets it", async () => {
    const later = "efterpi_6630_ourania_17";
    await othersEnd();
    await page.owner.post("/away", { command_id: command_id(), enabled: false });
    await shop.modelSays([bash(`make ${later}`), says(text("Έτοιμο."))]);
    const wish = { command_id: command_id(), goal: "Χτίσε", mode: "accept_edits" };
    const begun = await page.owner.post("/runs", wish);
    expect(begun.status, begun.text).toBe(201);
    type Listed = {
      questions: { approval_id: string; decision_revision: number; payload_sha256: string }[];
    };
    const list = async () => dataOf<Listed>(await page.owner.get("/approvals")).questions;
    await expect.poll(async () => (await list()).length, SLOWLY).toBe(1);
    const [question] = await list();
    const at = `/approvals/${question?.approval_id}/always`;
    const before = await page.owner.get(at);
    expect([
      before.status,
      before.text.includes(`always-make-${later.replaceAll("_", "-")}`),
    ]).toEqual([200, true]);
    const { sha256 } = dataOf<{ sha256: string }>(before);
    await shop.at.owner.call("trust.secret_set", { name: "kind", value: later });
    const body = () => ({
      command_id: command_id(),
      expected_revision: question?.decision_revision,
      payload_sha256: question?.payload_sha256,
    });
    const own = readFileSync(join(shop.at.home, "config", "rules.toml"), "utf8");
    for (const answer of [
      await page.owner.get(at),
      await page.owner.post(at, { ...body(), rule_sha256: sha256 }),
    ]) {
      expect([answer.status, answer.text.includes(later)]).toEqual([409, false]);
      expect(answer.text).toContain("a stored secret stands in this command");
    }
    expect(readFileSync(join(shop.at.home, "config", "rules.toml"), "utf8")).toBe(own);
    const no = await page.owner.post(`/approvals/${question?.approval_id}/deny`, body());
    expect(no.status, no.text).toBe(200);
    await othersEnd();
  }, 120_000);
});

describe("the terminal", () => {
  it("shows all that a check has written with stars where a word stood that has become a secret since", async () => {
    const later = "terpsichore_7714_erato_05";
    await othersEnd();
    await shop.modelSays([says(text("Έτοιμο."))]);
    // The kernel gives a mebibyte at a time, and here the word lies across the end of the first one.
    const before = `${".".repeat(2 ** 20 - 20)} before`;
    writeFileSync(shop.inProject("written.txt"), `${before} ${later} after\n`);
    const ran = await shop.cli(["run", "Κοίτα το", "--check", "cat written.txt missing.txt"]);
    expect(ran.exit, ran.screen).toBe(1);
    const look = () => shop.cli(["inspect", "last", "--check", "named-1"]);
    expect((await look()).out).toContain(`before ${later} after`);
    await shop.at.owner.call("trust.secret_set", { name: "terminal", value: later });
    const { out } = await look();
    expect(out).not.toContain(later);
    expect(out).toContain(`before ${"*".repeat(later.length)} after`);
    expect(out).toContain("a stored secret stood in it");
  }, 120_000);
});

it("the end of the session has nothing to hide", async () => {
  const answer = await page.owner.change("DELETE", "/auth/session");
  expect([answer.status, isIn(answer)]).toEqual([200, false]);
});
