/**
 * Which commands a person hears about beforehand, because a command of a run has no network, and which failures say that it was missing (plan §6.2).
 * Nothing is decided by it: whatever is not read here for certain is asked about as before, without a word more.
 */
import { describe, expect, it } from "vitest";
import { lacksNetwork, type NoNetwork, networkAsked } from "../src/index.ts";

const request = (command: object, more: object = {}) => ({
  ...{ permission: "process_exec", tool_class: "shell", command },
  ...more,
});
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
    "git clone \"$REPO\"",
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

describe("the words of a missing network", () => {
  it.each([
    "fatal: unable to access 'https://example.com/a.git/': Could not resolve host: example.com",
    "ssh: Could not resolve hostname example.com: nodename nor servname provided, or not known",
    "npm error network request to https://registry.npmjs.org/x failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
    "Error: getaddrinfo EAI_AGAIN registry.npmjs.org",
    "connect: Network is unreachable",
    "Temporary failure in name resolution",
    "Error: connect EPERM 93.184.216.34:443 - Local (0.0.0.0:0)",
    "nc: connectx to 93.184.216.34 port 443 (tcp) failed: Operation not permitted",
  ])("are found: %s", (line) => {
    expect(lacksNetwork(`before\n${line}\nafter`)).toBe(true);
  });

  it.each([
    "",
    "rm: a.txt: Operation not permitted",
    "Error: EPERM: operation not permitted, open '/x'",
    "connected\nrm: a.txt: Operation not permitted",
    "2 tests failed",
  ])("are not found where something else went wrong: %s", (line) => {
    expect(lacksNetwork(line)).toBe(false);
  });
});
