/** Notes of the person as the person has them: files with a head, in the memory folder of the program. */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectAt } from "../../src/work/project.ts";
import type { Workshop } from "./workshop.ts";

export interface WrittenNote {
  /** Below the memory folder. A note in `10_episodic` is in force at once; one in `20_semantic` waits for a yes. */
  readonly rel: string;
  readonly title: string;
  readonly body: string;
  /** The project of the workshop unless it says otherwise. */
  readonly project?: string;
  /** More lines of the head, such as `ai: no`. */
  readonly head?: readonly string[];
  readonly from?: string;
}

export const projectIdOf = async (shop: Workshop): Promise<string> =>
  (await projectAt(shop.root, shop.env)).ref.project_id;

/** The ID of the note. */
export async function writeNote(shop: Workshop, note: WrittenNote): Promise<string> {
  const { rel, title, body, head = [], from = "2026-12-01T10:00:00.000Z" } = note;
  const id = `note-${rel.replace(/^.*\//, "").replace(/\.md$/, "")}`;
  const project = note.project ?? (await projectIdOf(shop));
  const path = join(shop.at.home, "memory", rel);
  mkdirSync(dirname(path), { recursive: true });
  const lines = [
    ...["---", `id: ${id}`, `project: ${project}`, "origin: user", `valid_from: ${from}`],
    ...[`title: ${title}`, ...head, "---", body, ""],
  ];
  writeFileSync(path, lines.join("\n"));
  return id;
}
