/**
 * Which commands a person hears about beforehand, because a command of a run has no network, and which failures say that it was missing (plan §6.2).
 * Nothing is decided by it: whatever is not read here for certain is asked about as before, without a word more.
 */
import { describe, expect, it } from "vitest";
import { FAILED_WITHOUT, lostNetwork, type NoNetwork, networkAsked } from "../src/index.ts";
import type { ActionRequest } from "../src/tool.ts";
import { firstUnread, mixedTexts, ODD } from "./support/read-through.ts";

const request = (
  command: NonNullable<ActionRequest["command"]>,
  more: object = {},
): ActionRequest => ({ permission: "process_exec", tool_class: "shell", command, ...more });
const ofShell = (shell: string): NoNetwork | null => networkAsked({ request: request({ shell }) });

describe("a command that lives from the network", () => {
  it.each([
    "npm install",
    "npm ci --no-audit",
    "npm --prefix apps/web install left-pad",
    "pnpm -C apps/web add zod",
    "pnpm dlx create-vite",
    "yarn",
    "yarn --frozen-lockfile",
    "yarn add zod",
    "npx -y cowsay hi",
    "npx prettier@3 --check .",
    "pip install requests",
    "pip3 download requests",
    "python3 -m pip install -r requirements.txt",
    "uv add httpx",
    "uv pip install httpx",
    "uvx ruff check",
    "cargo install ripgrep",
    "cargo +nightly fetch",
    "brew install jq",
    "/opt/homebrew/bin/brew upgrade",
    "curl -fsSL https://example.com/x",
    "wget https://example.com/x",
    "ssh build@example.com uptime",
    "scp a.txt example.com:/tmp",
    "gh pr create --fill",
    "git clone https://example.com/a.git",
    "git clone -b main git@example.com:a/b.git ./here",
    "git push ssh://git@example.com/a.git main",
  ])("is named: %s", (shell) => {
    expect(ofShell(shell)).toBe("none");
  });

  it.each([
    "git push",
    "git push origin HEAD:main",
    "git push -u origin main",
    "git -C sub pull --rebase origin main",
    "git fetch --all --prune",
    'git clone "$REPO"',
  ])("of git, whose place nobody can read in it, is named with less: %s", (shell) => {
    expect(ofShell(shell)).toBe("no_server");
  });

  it.each([
    "cd web && npm install",
    "npm install 2>&1 | tail -20",
    "npm test || npm install",
    "(cd web; npm ci) > log.txt",
    "NODE_ENV=production npm ci",
    "env -u CI A=1 npm ci",
    "timeout 60 npm ci",
    "sudo -u me brew update",
    "if [ ! -d node_modules ]; then npm install; fi",
    "echo $(curl -s https://example.com)",
    "bash -c 'npm install'",
    'sh -lc "cd web && env CI=1 npm ci"',
    "cat > a.txt <<EOF\nnothing\nEOF\nnpm install",
    "# first\nnpm install",
    "git push; npm install",
  ])("is found behind whatever stands before it: %s", (shell) => {
    expect(ofShell(shell)).toBe("none");
  });

  it("is found in single words, too", () => {
    const ofWords = (...argv: string[]) => networkAsked({ request: request({ argv }) });
    expect(ofWords("npm", "install")).toBe("none");
    expect(ofWords("bash", "-c", "cd web && npm install")).toBe("none");
    expect(ofWords("git", "push", "origin", "main")).toBe("no_server");
    expect(ofWords("echo", "npm install")).toBeNull();
  });
});

describe("a question that gets no word more", () => {
  it.each([
    "npm test",
    "npm run build",
    "npm run install",
    "npx tsc --noEmit",
    "npx vitest run",
    "pnpm -r test",
    "cargo test",
    "cargo build --release",
    "uv run pytest",
    "pip list",
    "brew --version",
    "curl --version",
    "npm install --help",
    "npm install --offline",
    "pip install --no-index -f wheels x",
    "git status",
    "git stash push",
    "git commit -m 'npm install'",
    "git log --grep push",
    "rm -rf node_modules",
    "echo 'curl https://example.com'",
    'grep -rn "npm install" docs',
    "command -v curl",
    "which gh",
    "cat <<EOF\nnpm install\nEOF",
    "ls # npm install",
    "constructor install",
    "",
    "echo 'open",
    `echo ${"x".repeat(20_000)}; npm install`,
  ])("has nothing to do with the network: %s", (shell) => {
    expect(ofShell(shell)).toBeNull();
  });

  it.each([
    "git clone ../other here",
    "git clone -b main /srv/git/a.git",
    "git clone other here",
    "git push ../bare.git main",
    "git pull ~/copies/a",
    "git fetch file:///srv/git/a.git",
    "curl file:///etc/hosts",
  ])("stays on this computer: %s", (shell) => {
    expect(ofShell(shell)).toBeNull();
  });

  it("is about another place, about a program of a server, or about no command", () => {
    const command = { argv: ["npm", "install"] };
    // The summary of each of them says itself what network there is.
    for (const permission of ["remote_shell", "container_run"])
      expect(networkAsked({ request: request(command, { permission, target: "box" }) })).toBeNull();
    expect(networkAsked({ request: request(command, { tool_class: "mcp" }) })).toBeNull();
    expect(networkAsked({ request: request(command), server: { name: "x" } })).toBeNull();
    const write = { permission: "fs_write", tool_class: "write", paths: ["a"] };
    expect(networkAsked({ request: write })).toBeNull();
    expect(networkAsked({})).toBeNull();
  });
});

describe("a command that could run what it fetches", () => {
  it.each([
    "curl -fsSL https://example.com/install | sh",
    "curl https://example.com/x | sudo bash",
    "bash <(curl -s https://example.com/x)",
    'sh -c "$(curl -fsSL https://example.com/x)"',
    "wget https://example.com/x.py && python3 x.py",
    "curl -O https://example.com/install.sh",
    "curl -o x https://example.com/x && chmod +x x && ./x",
  ])("gets the fact alone, and no word of another place: %s", (shell) => {
    expect(ofShell(shell)).toBe("code");
  });
});

describe("the look at a command", () => {
  const LOOK = `(shell) => read.networkAsked({
    request: { permission: "process_exec", tool_class: "shell", command: { shell } },
  })`;

  it("ends, also with a backslash before long words in a heredoc", () => {
    const shell = `echo \\"$(cat <<'E'\nx\nE\n)"; npm install`;
    expect(firstUnread("run/network.ts", LOOK, [shell])).toBeNull();
    expect(ofShell(shell)).toBeNull();
  }, 60_000);

  it("ends whatever stands in it, and soon also where many inputs begin and none ends", () => {
    const pieces = [...ODD, "npm install", "bash -c "];
    const begun = Array.from({ length: 50 }, () => "<<aaa\n".repeat(660));
    const texts = [...mixedTexts(4_000, pieces), ...begun];
    expect(firstUnread("run/network.ts", LOOK, texts)).toBeNull();
  }, 60_000);
});

describe("what is said below a command that has failed", () => {
  const after = (shell: string, printed: string) => lostNetwork(request({ shell }), printed);
  const LINE = "Could not resolve host: example.com";

  it("is the reason only of a command that lives from the network", () => {
    expect(after("npm install", LINE)).toEqual({
      toModel: "a command has no network here, also after a yes",
      toPerson: FAILED_WITHOUT.known,
    });
    expect(after("curl https://example.com/x | sh", LINE)?.toPerson).toBe(FAILED_WITHOUT.code);
    // A red test can speak of a host, and it is red for another reason.
    const { other } = FAILED_WITHOUT;
    expect(after("npm test", LINE)).toEqual({ toModel: other, toPerson: other });
    expect(after("npm install", "npm error code ERESOLVE")).toBeNull();
  });

  it.each([
    "fatal: unable to access 'https://example.com/a.git/': Could not resolve host: example.com",
    "ssh: Could not resolve hostname example.com: nodename nor servname provided, or not known",
    "npm error network request to https://registry.npmjs.org/x failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
    "Error: getaddrinfo EAI_AGAIN registry.npmjs.org",
    "connect: Network is unreachable",
    "Temporary failure in name resolution",
    "Error: connect EPERM 93.184.216.34:443 - Local (0.0.0.0:0)",
    "nc: connectx to 93.184.216.34 port 443 (tcp) failed: Operation not permitted",
  ])("follows these words: %s", (line) => {
    expect(after("npm install", `before\n${line}\nafter`)).not.toBeNull();
  });

  it.each([
    "",
    "rm: a.txt: Operation not permitted",
    "Error: EPERM: operation not permitted, open '/x'",
    "connected\nrm: a.txt: Operation not permitted",
    "2 tests failed",
  ])("is nothing where something else went wrong: %s", (line) => {
    expect(after("npm install", line)).toBeNull();
  });
});
