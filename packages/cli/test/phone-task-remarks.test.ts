/**
 * The four remarks on the task of the phone (plan §13, function 1, R1; the reading of 736c1f74). The kernel, the run and the port that the
 * channel uses are real: each remark is shown by a run of the workshop or by that port. A read of a pipe is made in a process of its own, so
 * that a read which waits is stopped by the test, and not by the runner.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionOf } from "@harness/gateways";
import { answerWithTask, type TaskPort } from "@harness/gateways/whatsapp";
import { changesIn } from "@harness/orchestrator";
import { describe, expect, it } from "vitest";
import { say } from "../../gateways/src/whatsapp/words.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { diffWithout, secretNamed } from "../src/gateway/files.ts";
import { phoneTasks, runIdOf } from "../src/gateway/phone-task.ts";
import { checksFor } from "../src/work/checks.ts";
import { contractOf } from "../src/work/contract.ts";
import { projectAt, projectId } from "../src/work/project.ts";
import { Workshop, writes } from "./support/workshop.ts";

const ASSISTANT = "15555550199";
const OWNER_CHAT = "15555550100@s.whatsapp.net";
// The same owner, from another device: a second chat, with its own conversation.
const OWNER_OTHER_DEVICE = "15555550100:2@s.whatsapp.net";
const KEY = "in:the-same-message-key";
const SECRET = "clave-secreta-7731";
const READER = fileURLToPath(new URL("./support/read-inside-child.ts", import.meta.url));

/** The port of the phone for the project of the workshop, as the channel makes it. */
function portOf(shop: Workshop, closing: AbortSignal, beginWait?: number): TaskPort {
  return phoneTasks({
    io: { env: shop.env, interrupted: new AbortController().signal },
    system: shop.at.system,
    projects: async () => [{ project_id: projectId(shop.root), root: shop.root }],
    words: [],
    localOnly: false,
    closing,
    ...(beginWait === undefined ? {} : { beginWait }),
  });
}

/** The conversation of a chat about the project of the workshop: a chat has one, and another chat has its own. */
function sessionFor(shop: Workshop, chat_id: string): Promise<string> {
  return sessionOf(
    shop.at.system,
    { channel: "whatsapp", account: ASSISTANT, chat_id },
    projectId(shop.root),
    { surface: "whatsapp", mode: "ask", model_profile: "default" },
  );
}

/** What the reader says about one file of a folder, in a process of its own that is stopped after ten seconds. */
function readerSays(folder: string, name: string): string {
  return execFileSync(process.execPath, [READER, folder, name], {
    encoding: "utf8",
    timeout: 10_000,
  });
}

describe("a pipe in the place of a file of the copy", () => {
  it("is not waited for by a read, and a regular file of the same folder is still read", () => {
    const folder = mkdtempSync(join(tmpdir(), "phone-read-"));
    try {
      execFileSync("mkfifo", [join(folder, "pipe")]);
      writeFileSync(join(folder, "a.txt"), "ένα\n");
      expect(readerSays(folder, "pipe")).toBe("null");
      expect(readerSays(folder, "a.txt")).toBe(`bytes ${Buffer.byteLength("ένα\n")}`);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the excerpt for the phone", () => {
  it("names a file whose name says it is a secret and shows none of its lines, and a stored secret in a new file is not in the excerpt", async () => {
    const shop = await Workshop.open({ keepsSecrets: true });
    const closing = new AbortController();
    try {
      await shop.at.owner.call("trust.secret_set", { name: "phone-task-test", value: SECRET });
      await shop.scene([
        writes("credentials.json", `{"token": "${SECRET}"}\n`, "w1"),
        writes("keys.txt", "llave\n", "w2"),
        writes("notes.txt", `la clave es ${SECRET}\n`, "w3"),
        says(text("Έγραψα τα αρχεία.")),
      ]);
      const session_id = await sessionFor(shop, OWNER_CHAT);
      const done = await portOf(shop, closing.signal).run({
        project_id: projectId(shop.root),
        goal: "γράψε τα αρχεία",
        key: KEY,
        session_id,
      });
      expect(done.state).toBe("succeeded");
      expect(done.diff).toContain(
        "--- new file: credentials.json (not shown: its name says it holds a secret)",
      );
      expect(done.diff).toContain(
        "--- new file: keys.txt (not shown: its name says it holds a secret)",
      );
      expect(done.diff).toContain("notes.txt");
      expect(done.diff).not.toContain(SECRET);
      expect(done.diff).not.toContain("llave");
    } finally {
      closing.abort();
      await shop.close();
      await closeReplays();
    }
  }, 300_000);

  it("a stored secret that the cut of the excerpt goes through is taken out before the cut, so none of its letters is shown", async () => {
    const shop = await Workshop.open({ keepsSecrets: true });
    const closing = new AbortController();
    try {
      await shop.at.owner.call("trust.secret_set", { name: "phone-task-cut", value: SECRET });
      // The excerpt keeps 1,500 letters. The one line of the new file is placed so that the secret begins six letters before that cut: the
      // header of the file (25 letters) and the letters before the secret make 1,494 letters in all.
      const before = "a".repeat(1_500 - 31);
      await shop.scene([
        writes("notes.txt", `${before}${SECRET}\n`, "w4"),
        says(text("Έγραψα το αρχείο.")),
      ]);
      const session_id = await sessionFor(shop, OWNER_CHAT);
      const done = await portOf(shop, closing.signal).run({
        project_id: projectId(shop.root),
        goal: "γράψε το αρχείο",
        key: KEY,
        session_id,
      });
      expect(done.state).toBe("succeeded");
      expect(done.diff).toContain("notes.txt");
      expect(done.diff).not.toContain("clave");
    } finally {
      closing.abort();
      await shop.close();
      await closeReplays();
    }
  }, 300_000);
});

describe("a run that no worker has taken", () => {
  it("is told to the chat after the bound, and the same message, sent again, finds the run and is not waited for for ever", async () => {
    const shop = await Workshop.open();
    const closing = new AbortController();
    try {
      await shop.scene([says(text("unused"))]);
      const session_id = await sessionFor(shop, OWNER_CHAT);
      const project = await projectAt(shop.root, shop.env);
      // A run that is submitted, and that no worker takes: it stays where the kernel put it.
      const contract = contractOf({
        runId: runIdOf(KEY, session_id),
        sessionId: session_id,
        project,
        goal: "Όλη η δουλειά",
        mode: "worktree",
        checks: checksFor("worktree", [], null),
        privacy: { local_only: false, allowed_providers: ["replay"] },
        caps: {},
      });
      await shop.at.system.call("run.submit", { contract });
      const port = portOf(shop, closing.signal, 300);
      const done = await port.run({
        project_id: projectId(shop.root),
        goal: "γράψε κάτι",
        key: KEY,
        session_id,
      });
      expect(done.state).toBe("not_begun");
      expect(done.summary).toBe("");
      // The chat hears the sentence of the words table, and the message is answered with it.
      const answer = await answerWithTask(port)({
        key: KEY,
        project_id: projectId(shop.root),
        session_id,
        text: "γράψε κάτι",
        forwarded: false,
      });
      expect(answer).toBe(say("task_not_begun", "el"));
    } finally {
      closing.abort();
      await shop.close();
      await closeReplays();
    }
  }, 30_000);
});

describe("two chats of one owner", () => {
  it("the same key in two conversations: each message is answered by its own run, and no run is shared", async () => {
    const shop = await Workshop.open();
    const closing = new AbortController();
    try {
      await shop.scene([
        writes("one.txt", "1\n", "w1"),
        says(text("Πρώτη συνομιλία.")),
        writes("two.txt", "2\n", "w2"),
        says(text("Δεύτερη συνομιλία.")),
      ]);
      const first = await sessionFor(shop, OWNER_CHAT);
      const second = await sessionFor(shop, OWNER_OTHER_DEVICE);
      expect(second).not.toBe(first);
      const port = portOf(shop, closing.signal);
      const project_id = projectId(shop.root);
      const a = await port.run({
        project_id,
        goal: "γράψε το one.txt",
        key: KEY,
        session_id: first,
      });
      const b = await port.run({
        project_id,
        goal: "γράψε το two.txt",
        key: KEY,
        session_id: second,
      });
      expect(a.summary).toBe("Πρώτη συνομιλία.");
      expect(b.summary).toBe("Δεύτερη συνομιλία.");
      expect(b.reference).not.toBe(a.reference);
    } finally {
      closing.abort();
      await shop.close();
      await closeReplays();
    }
  }, 300_000);
});

describe("the names that say a secret", () => {
  it("names the files of a secret, a key, a token or a credential, and not the names that only contain such a word", () => {
    for (const name of [
      ".env",
      ".env.local",
      "keys.txt",
      "api-key.json",
      "credentials.json",
      "id_rsa",
      "server.pem",
      "tokens.txt",
    ])
      expect(secretNamed(name)).toBe(true);
    for (const name of [
      "monkey.py",
      "tokenizer.ts",
      "environment.md",
      "notes.txt",
      "src/keyboard.ts",
    ])
      expect(secretNamed(name)).toBe(false);
  });

  it("a file of code that has a token or a password in its name is not a secret name, so the phone reads it", () => {
    for (const name of ["design-tokens.css", "tokens.css", "password-field.tsx"])
      expect([name, secretNamed(name)]).toEqual([name, false]);
  });
});

describe("the diff that the phone sees, with names that git quotes", () => {
  it("shows the sections of the files that are not secret, and none of the secret ones, whatever their names are", async () => {
    const folder = mkdtempSync(join(tmpdir(), "odd-names-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
          cwd: folder,
          encoding: "utf8",
        });
      git("init", "-q");
      // Names with a quote, a tab, a ` b/` in a folder, and Greek letters: git writes each of them in quotes, or in a form that a header
      // cannot be read from.
      const ok = ['we"ird.txt', "tab\tname.txt", "x b/y.txt", "κείμενο.txt"];
      const secret = ['pass"word.pem', "tab\tkey.pem", "x b/secret.env", "κλειδί.pem"];
      mkdirSync(join(folder, "x b"));
      for (const name of [...ok, ...secret]) writeFileSync(join(folder, name), "before\n");
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      ok.forEach((name, n) => {
        writeFileSync(join(folder, name), `OK-${n}-marker\n`);
      });
      secret.forEach((name, n) => {
        writeFileSync(join(folder, name), `SECRET-${n}-marker\n`);
      });
      // The names are git's own list of the changed files; the secret ones are left out by git, and each is named.
      const changes = await changesIn(folder, "HEAD");
      const shown = await diffWithout(folder, "HEAD", changes.files.filter(secretNamed));
      secret.forEach((_, n) => {
        expect(shown).not.toContain(`SECRET-${n}-marker`);
      });
      ok.forEach((_, n) => {
        expect(shown).toContain(`OK-${n}-marker`);
      });
      expect(shown).toContain('--- pass"word.pem (not shown: its name says it holds a secret)');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
