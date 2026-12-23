/** A small git project with one commit. */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const AUTHOR = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

export const git = (folder: string, ...args: string[]): string =>
  execFileSync("git", ["-C", folder, ...AUTHOR, ...args], { encoding: "utf8" }).trim();

export function makeRepo(base: string): string {
  const repo = join(base, "έργο με κενά");
  mkdirSync(join(repo, "docs"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "docs", "a.md"), "πρώτη γραμμή\n");
  writeFileSync(join(repo, ".gitignore"), "out/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  return repo;
}
