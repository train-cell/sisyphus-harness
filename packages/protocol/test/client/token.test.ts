import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

import { KernelError } from "../../src/client/errors.ts";
import { readToken, Token } from "../../src/client/token.ts";

const base: string[] = [];

async function homeWithToken(
  mode: number,
  content?: string,
): Promise<{ home: string; token: string }> {
  const dir = await mkdtemp(join(tmpdir(), "tok-"));
  base.push(dir);
  const home = join(dir, "home");
  await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const file = join(home, "run", "owner.token");
  await writeFile(file, content ?? `${token}\n`, { mode });
  await chmod(file, mode);
  return { home, token };
}

afterAll(async () => {
  for (const dir of base) await rm(dir, { recursive: true, force: true });
});

describe("token files", () => {
  it("reads a file of this user with mode 0600 and hands out the value", async () => {
    const { home, token } = await homeWithToken(0o600);
    const read = await readToken(home, "owner.token");
    expect(read.reveal()).toBe(token);
  });

  it("refuses a file with mode 0644 and says the mode, never the value", async () => {
    const { home, token } = await homeWithToken(0o644);
    const error = await readToken(home, "owner.token").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(KernelError);
    const kernelError = error as KernelError;
    expect(kernelError.code).toBe("ERR_TOKEN_FILE");
    expect(kernelError.outcome).toBe("not_sent");
    expect(kernelError.details.mode).toBe("0644");
    expect(JSON.stringify(kernelError)).not.toContain(token);
    expect(`${kernelError.stack}`).not.toContain(token);
  });

  it("refuses a file that belongs to another user, even with mode 0600", async () => {
    const { home } = await homeWithToken(0o600);
    const other = (process.getuid?.() ?? 0) + 1;
    const error = await readToken(home, "owner.token", { ownerUid: other }).catch(
      (caught: unknown) => caught,
    );
    expect((error as KernelError).code).toBe("ERR_TOKEN_FILE");
  });

  it("refuses a missing file, a damaged value and a symbolic link", async () => {
    const { home } = await homeWithToken(0o600, "not a token\n");
    const damaged = await readToken(home, "owner.token").catch((caught: unknown) => caught);
    expect((damaged as KernelError).code).toBe("ERR_TOKEN_FILE");
    const empty = await readToken(join(home, "missing"), "owner.token").catch(
      (caught: unknown) => caught,
    );
    expect((empty as KernelError).code).toBe("ERR_TOKEN_FILE");
    const linked = await homeWithToken(0o600);
    const target = join(linked.home, "run", "owner.token");
    const other = join(linked.home, "run", "other.token");
    await writeFile(other, `${linked.token}\n`, { mode: 0o600 });
    await rm(target);
    await symlink(other, target);
    const refused = await readToken(linked.home, "owner.token").catch((caught: unknown) => caught);
    expect((refused as KernelError).code).toBe("ERR_TOKEN_FILE");
  });

  it("keeps a token out of every text it can reach", () => {
    const token = new Token("ab".repeat(32));
    expect(String(token)).toBe("[token]");
    expect(`${token}`).toBe("[token]");
    expect(JSON.stringify({ token })).toBe('{"token":"[token]"}');
    expect(inspect(token)).not.toContain("ab".repeat(4));
    expect(Object.keys(token)).toEqual([]);
    expect(token.reveal()).toBe("ab".repeat(32));
  });

  it("refuses a value that is not 64 hexadecimal digits", () => {
    expect(() => new Token("xyz")).toThrow(KernelError);
    expect(() => new Token("AB".repeat(32))).toThrow(KernelError);
  });
});
