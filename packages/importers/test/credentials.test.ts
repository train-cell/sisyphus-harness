/** What counts as a credential, and what does not (plan §7.7). Every value here is made up. */

import { isSecretName } from "@harness/mcp";
import { describe, expect, it } from "vitest";
import { isPrivateFile, withoutCredentials } from "../src/credentials.ts";

/** Made of pieces, so that no scanner takes this file for a leak. */
const made = (...parts: string[]) => parts.join("");
const KEY = made("sk", "-ant-", "a1B2c3D4e5F6g7H8i9J0k1L2");
const RANDOM = made("q8Zr", "T2vW9x", "K4mN7p");

describe("credentials", () => {
  it.each([
    ["by their form", `use ${KEY} here`, "use [key removed] here"],
    ["behind a word", `api_key = "${RANDOM}"`, 'api_key = "[credential removed]"'],
    [
      "in JSON",
      `{"password": "${RANDOM}", "a": 1}`,
      '{"password": "[credential removed]", "a": 1}',
    ],
    ["in a shell", `export MY_TOKEN=${RANDOM}`, "export MY_TOKEN=[credential removed]"],
    ["in Greek", `ο κωδικός: ${RANDOM}`, "ο κωδικός: [credential removed]"],
    [
      "in an address",
      `postgres://user:${RANDOM}@db.example/x`,
      "postgres://user:[credential removed]@db.example/x",
    ],
  ])("are taken out %s", (_where, text, expected) => {
    expect(withoutCredentials(text)).toEqual({ text: expected, lines: [1] });
  });

  const GONE = "[credential removed]";
  it.each([
    ["in Greek with the other form of the accent", `ο κωδικός: ${RANDOM}`.normalize("NFD")],
    ["in Greek capitals", `ΚΩΔΙΚΟΣ: ${RANDOM}`],
    ["in Greek without an accent", `κωδικος: ${RANDOM}`],
    ["in more Greek words", `Κωδικός πρόσβασης: ${RANDOM}`],
    ["behind another Greek word", `Συνθηματικό = ${RANDOM}`],
    ["behind a Greek key", `κλειδί API: ${RANDOM}`],
    ["in a Greek sentence", `ο κωδικός είναι ${RANDOM}.`],
    ["in a sentence", `The password is ${RANDOM}, tell nobody`],
    ["in both languages", `Το API key για το staging: ${RANDOM}`],
    ["behind a short name", `DB_PASS=${RANDOM}`],
    ["behind a shorter name", `MYSQL_PWD=${RANDOM}`],
    ["in a line for a server", `machine x.example login me password ${RANDOM}`],
    ["behind an option", `deploy --token ${RANDOM} now`],
    ["with a user", `curl -u me:${RANDOM} https://x.example`],
    ["in bold", `**Token:** ${RANDOM}`],
    ["beside a bold word", `**Token**: ${RANDOM}`],
    ["in a table", `| token | ${RANDOM} |`],
    ["in XML", `<password>${RANDOM}</password>`],
    ["in a block", `password: |\n  ${RANDOM}`],
    ["as a part of an address", `https://x.example/sse?key=${RANDOM}&a=1`],
    ["as the user of an address", `https://${RANDOM}@x.example/a.git`],
    ["with signs in it", `password: ${made("p@", "$$", "w0rd!x")}`],
    ["when it is short", `password: ${made("hun", "ter2")}`],
    ["when it begins like an example", `password: ${made("my", "P4ssw0rd99")}`],
  ])("are taken out %s", (_where, text) => {
    const { text: clean, lines } = withoutCredentials(text);
    expect(clean).toContain(GONE);
    expect(clean).not.toContain(RANDOM);
    expect(clean).not.toMatch(/w0rd|ter2|P4ss/);
    expect(lines).toHaveLength(1);
  });

  it("are taken out with a whole block of another kind of key", () => {
    const text = [
      made("-----BEGIN PGP ", "PRIVATE KEY BLOCK-----"),
      `AAAA${RANDOM}`,
      made("-----END PGP ", "PRIVATE KEY BLOCK-----"),
    ].join("\n");
    expect(withoutCredentials(`${text}\nend`)).toEqual({
      text: "[private key removed]\nend",
      lines: [1],
    });
  });

  it("leave alone what is a word about them", () => {
    for (const text of [
      "Never print a token. The password is in the keychain.",
      "token: getToken()",
      `api_key: \${API_KEY}`,
      'password = "your-password-here"',
      "TOKEN=<token>",
      "secret: xxxxxxxxxxxx",
      "tokens: 2500",
      "Μην γράφεις ποτέ τον κωδικό σε αρχείο.",
      "Ο κωδικός είναι στο keychain. Το κλειδί είναι μυστικό.",
      "The password is required and has at least 12 characters.",
      "pass: 12 tests, fail: 0",
      "Use --token TOKEN or --token <token> --port 8080",
      "| token | what it is |",
      "| password | string2 | the password |",
      "max_tokens: 4096, token_limit = 128000",
      "curl -u user:password https://x.example",
      "git clone https://github.com/org1/repo2",
      "const tokenCount = countTokens2(text)",
      "The key: Ctrl-C2 stops it",
      "https://x.example/search?key=name&sort=1",
      "Run it with -u root:wheel",
      "password: test1234",
    ]) {
      expect(withoutCredentials(text)).toEqual({ text, lines: [] });
    }
  });

  it("are named by the line of the file, also after a key with several lines", () => {
    const key = [
      made("-----BEGIN ", "PRIVATE KEY-----"),
      "AAAA",
      "BBBB",
      made("-----END ", "PRIVATE KEY-----"),
    ];
    const text = ["one", ...key, "two", `token=${RANDOM}`, "three"].join("\n");
    const { text: clean, lines } = withoutCredentials(text);
    expect(clean).toBe("one\n[private key removed]\ntwo\ntoken=[credential removed]\nthree");
    expect(lines).toEqual([2, 7]);
  });

  it("have names and files of their own", () => {
    for (const name of [
      "GITHUB_TOKEN",
      "x-api-key",
      "Authorization",
      "DB_PASSWORD",
      "SESSION_COOKIE",
    ])
      expect([name, isSecretName(name)]).toEqual([name, true]);
    for (const name of ["PATH", "NODE_ENV", "LOG_LEVEL", "HOME"])
      expect([name, isSecretName(name)]).toEqual([name, false]);
    for (const path of [
      ...[".env", "a/.env.local", "prod.env", "x/id_rsa", "id_ed25519.bak", "server.pem", "a.p8"],
      ...[".netrc", ".git-credentials", ".pgpass", ".htpasswd", ".ssh/config", ".aws/credentials"],
      ...["secrets.yaml", "a/Secrets.JSON", "credentials.toml", "service-account.json", "x.kdbx"],
    ])
      expect([path, isPrivateFile(path)]).toEqual([path, true]);
    for (const path of [".env.example", "keys.md", "environment.ts", "id_rsa.pub", "secrets.md"])
      expect([path, isPrivateFile(path)]).toEqual([path, false]);
  });

  it("a file named for a token or a password is private when it holds data, and a file of code that has the word is not", () => {
    for (const path of [
      "token.txt",
      "tokens.json",
      "a/passwords.yaml",
      "password.env",
      "a/passwd",
      "Tokens.TOML",
    ])
      expect([path, isPrivateFile(path)]).toEqual([path, true]);
    for (const path of [
      "tokenizer.ts",
      "design-tokens.css",
      "tokens.css",
      "password-field.tsx",
      "tokens.ts",
      "passwords.js",
    ])
      expect([path, isPrivateFile(path)]).toEqual([path, false]);
  });
});
