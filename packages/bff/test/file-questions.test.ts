/**
 * A question about files on the page of this computer and on a paired phone (finding H2 of the audit, D240): both get the lines that the kernel has
 * made, and a phone says yes only to what it was given whole. The kernel is real, and the phone speaks HTTPS with the home listener.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { WebServer } from "../src/server.ts";
import type { Decided, FilesCard, Question, QuestionList, RunView } from "../src/wire.ts";
import { Phone, type TestCertificate, testCertificate, typeWords } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { Browser, codeOf, dataOf } from "./support/web.ts";

let lab: Lab;
let certificate: TestCertificate;
let server: WebServer;
let page: Browser;
let phone: Phone;
beforeAll(async () => {
  lab = await Lab.open();
  certificate = testCertificate();
  const home = { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key };
  server = await lab.serve({ home });
  page = await Browser.signIn(server);
  const { words } = dataOf<{ words: string }>(
    await page.post("/devices/pair", { acts_for_owner: true }),
  );
  phone = new Phone(server, certificate, await typeWords(server, certificate, words));
}, 60_000);
afterAll(() => lab.close());

let commands = 0;
const answerTo = ({ decision_revision, payload_sha256 }: Question) => {
  commands += 1;
  return {
    command_id: `cmd-files-${commands}`,
    expected_revision: decision_revision,
    payload_sha256,
  };
};
const yesOf = (question: Question) =>
  phone.ask("POST", `/approvals/${question.approval_id}/approve`, answerTo(question));
const filesOf = (by: { read: Browser["read"] }, { approval_id }: Question) =>
  by.read<FilesCard>(`/approvals/${approval_id}/files`);
const signs = ({ files }: FilesCard) =>
  files.map(({ lines }) => lines.map(({ sign, text }) => sign + text));

it("shows the same lines on the page and on the phone, and the page can answer", async () => {
  await lab.run("run-files-page");
  writeFileSync(join(lab.root, "notes.md"), "ένα\nδύο\nτρία\n");
  const asked = await lab.fileQuestion("run-files-page", {
    "notes.md": "ένα\n2\nτρία\n",
    "src/νέο.txt": "x\n",
  });
  const { questions } = await page.read<QuestionList>("/approvals");
  const question = questions.find(({ approval_id }) => approval_id === asked.approval_id);
  expect(question?.files).toEqual(["notes.md", "src/νέο.txt"]);
  const seen = await filesOf(page, asked);
  expect(seen).toMatchObject({
    files: [
      { path: "notes.md", how: "changed", added: 1, removed: 1, why: null },
      { path: "src/νέο.txt", how: "new", added: 1, removed: 0 },
    ],
    ...{ is_whole: true, is_too_long: false },
  });
  expect(signs(seen)).toEqual([[" ένα", "-δύο", "+2", " τρία"], ["+x"]]);
  expect(await filesOf(phone, asked)).toEqual(seen);
  const yes = await page.post(`/approvals/${asked.approval_id}/approve`, answerTo(asked));
  expect(dataOf<Decided>(yes).status).toBe("approved");
  const { approvals } = await page.read<RunView>("/runs/run-files-page");
  expect(approvals.answers).toMatchObject([{ status: "approved", surface: "studio" }]);
}, 60_000);

it("takes a yes of the phone only after it was given every line", async () => {
  await lab.run("run-files-phone");
  const asked = await lab.fileQuestion("run-files-phone", { "a.md": "α\nβ\n" });
  const early = await yesOf(asked);
  expect([early.status, codeOf(early)]).toEqual([403, "ERR_NEEDS_TERMINAL"]);
  expect((await filesOf(phone, asked)).is_whole).toBe(true);
  expect(dataOf<Decided>(await yesOf(asked)).status).toBe("approved");
}, 60_000);

it.each([
  ["more lines than it shows", () => "γραμμή\n".repeat(401), true],
  ["a line that is cut", () => `${"α".repeat(2_500)}\n`, false],
] as const)(
  "gives the phone no yes to %s, and takes its no",
  async (name, text, is_too_long) => {
    const run = `run-files-${name.replaceAll(" ", "-")}`;
    await lab.run(run);
    const asked = await lab.fileQuestion(run, { "long.md": text() });
    const seen = await filesOf(phone, asked);
    expect(seen).toMatchObject({ is_whole: false, is_too_long });
    // A part of the lines is never shown as if it were everything.
    expect(seen.files[0]?.lines.length).toBe(is_too_long ? 0 : 1);
    expect(codeOf(await yesOf(asked))).toBe("ERR_NEEDS_TERMINAL");
    // At the computer all of them can be read.
    expect((await filesOf(page, asked)).files[0]?.lines.length).toBeGreaterThan(0);
    const no = await phone.ask("POST", `/approvals/${asked.approval_id}/deny`, answerTo(asked));
    expect(no.status, no.text).toBe(200);
  },
  60_000,
);

it("hides a secret that was stored after the question, and takes no yes of the phone then", async () => {
  await lab.run("run-files-secret");
  const later = "kept-after-the-files-7731";
  const asked = await lab.fileQuestion("run-files-secret", {
    "b.md": `χ ${later} ψ\n`,
    [`${later}.md`]: "x\n",
  });
  await lab.at.owner.call("trust.secret_set", { name: "later-files", value: later });
  const seen = await phone.ask("GET", `/approvals/${asked.approval_id}/files`);
  expect(seen.text).not.toContain(later);
  const { files, is_whole } = dataOf<FilesCard>(seen);
  expect([is_whole, files.some(({ path }) => /\*{3}.*\.md$/.test(path))]).toEqual([false, true]);
  expect(codeOf(await yesOf(asked))).toBe("ERR_NEEDS_TERMINAL");
}, 60_000);

it("gives the lines to no phone that may not answer: one that only reads, one without its session, and one that was withdrawn", async () => {
  await lab.run("run-files-who");
  const phoneThat = async (acts_for_owner: boolean) => {
    const { words } = dataOf<{ words: string }>(
      await page.post("/devices/pair", { acts_for_owner }),
    );
    return new Phone(server, certificate, await typeWords(server, certificate, words));
  };
  // A question is for the phones that were there when it was asked.
  const [reader, answerer] = [await phoneThat(false), await phoneThat(true)];
  const text = "μόνο-για-εσένα";
  const asked = await lab.fileQuestion("run-files-who", { "μυστικό.md": `${text}\n` });
  const at = `/approvals/${asked.approval_id}/files`;
  const later = await phoneThat(true);
  const before = await answerer.ask("GET", at);
  expect([before.status, before.text.includes(text)]).toEqual([200, true]);
  const refused = [
    [await reader.ask("GET", at), 409, "ERR_NOT_OPEN"],
    [await later.ask("GET", at), 409, "ERR_NOT_OPEN"],
    [await answerer.raw("GET", `/api/v1${at}`, { cookie: "" }), 401, "ERR_SESSION"],
    [await answerer.raw("GET", `/api/v1${at}`, { "x-csrf-token": "x" }), 401, "ERR_SESSION"],
  ] as const;
  await lab.at.owner.call("trust.device_revoke", { device_id: answerer.id });
  for (const [answer, status, code] of [
    ...refused,
    [await answerer.ask("GET", at), 401, "ERR_SESSION"] as const,
  ]) {
    expect([answer.status, codeOf(answer)]).toEqual([status, code]);
    expect(answer.text).not.toContain(text);
    expect(answer.text).not.toContain("μυστικό.md");
  }
}, 60_000);

it("gives a phone at most a quarter of a mebibyte, and of more than it may show the names and the counts alone", async () => {
  await lab.run("run-files-most");
  // Three bytes for each letter, in as many lines and letters as a phone shows.
  const full = await lab.fileQuestion("run-files-most", {
    "full.md": `${"€".repeat(99)}\n`.repeat(400),
  });
  const seen = await phone.ask("GET", `/approvals/${full.approval_id}/files`);
  expect(dataOf<FilesCard>(seen)).toMatchObject({ is_whole: true, is_too_long: false });
  const bytes = Buffer.byteLength(seen.text);
  expect(bytes).toBeGreaterThan(3 * 99 * 400);
  expect(bytes).toBeLessThan(256 << 10);
  await phone.ask("POST", `/approvals/${full.approval_id}/deny`, answerTo(full));
  await lab.run("run-files-many");
  const names = Array.from({ length: 100 }, (_, at) => [`many/${at}.md`, `${"€".repeat(500)}\n`]);
  const many = await lab.fileQuestion("run-files-many", Object.fromEntries(names));
  const cut = await phone.ask("GET", `/approvals/${many.approval_id}/files`);
  const card = dataOf<FilesCard>(cut);
  expect([card.files.length, card.is_whole, card.is_too_long]).toEqual([100, false, true]);
  expect(cut.text).not.toContain("€");
  expect(Buffer.byteLength(cut.text)).toBeLessThan(32 << 10);
}, 60_000);

it("has no lines of a question about a command, and none of one that does not wait", async () => {
  await lab.run("run-files-none");
  const { approval_id } = await lab.question("run-files-none", "touch plain.txt");
  expect((await page.get(`/approvals/${approval_id}/files`)).status).toBe(404);
  expect((await page.get("/approvals/nobody/files")).status).toBe(409);
}, 60_000);
