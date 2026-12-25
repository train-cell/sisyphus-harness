/**
 * The words behind the question mark of an address, read in one way by every route. Which words an address knows stands in its row of the
 * table, and the common door refuses any other one (`routes/web.ts`). Here a word is checked and becomes a value.
 */
import { badRequest } from "./errors.ts";
import type { Grant } from "./sessions.ts";

const LONGEST_NAME = 200;
const LONGEST_CURSOR = 512;
/** The most that one page of a list holds, and what it holds when the page did not say. */
const MOST_LISTED = 200;
export const USUAL_LISTED = 50;

/** What a word is read from. */
interface Asked {
  readonly req: { query(name: string): string | undefined };
}

export function queryText(c: Asked, name: string): string | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  if (value.trim() === "" || [...value].length > LONGEST_NAME)
    throw badRequest(`${name} has to be a text with 1 to ${LONGEST_NAME} letters`);
  return value;
}

export function limitIn(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || limit < 1 || limit > MOST_LISTED)
    throw badRequest(`limit has to be a whole number from 1 to ${MOST_LISTED}`);
  return limit;
}

/** The page's paging: the limit and the cursor it sent, which the kernel checks. */
export function pageOf(c: Asked, fallback?: number): { limit?: number; cursor?: string } {
  const limit = limitIn(c.req.query("limit")) ?? fallback;
  const cursor = c.req.query("cursor");
  if (cursor !== undefined && (cursor.trim() === "" || [...cursor].length > LONGEST_CURSOR))
    throw badRequest(`cursor has to be a text of 1 to ${LONGEST_CURSOR} letters`);
  return { ...optional("limit", limit), ...optional("cursor", cursor) };
}

/** A time in the form that the kernel writes: the date, the time to the millisecond, and Z. Any other text is not a time of the kernel. */
export function timeIn(c: Asked, name: string): string | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    throw badRequest(`${name} has to be a UTC time of the form 2026-01-01T00:00:00.000Z`);
  return value;
}

export function oneOf<const Word extends string>(
  c: Asked,
  name: string,
  words: readonly Word[],
): Word | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  const found = words.find((one) => one === value);
  if (found === undefined) throw badRequest(`${name} has to be one of: ${words.join(", ")}`);
  return found;
}

/** A word whose list stands in the contract. The list is not written here a second time. */
export function wordOf<T>(
  c: Asked,
  name: string,
  contract: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): T | undefined {
  const value = c.req.query(name);
  if (value === undefined) return undefined;
  const found = contract.safeParse(value);
  if (!found.success) throw badRequest(`${name} has a word that is not known here`);
  return found.data;
}

/** A member of a question to the kernel, or none when the page did not ask for it. */
export const optional = <Name extends string, Value>(
  name: Name,
  value: Value | undefined,
): { [Key in Name]?: Value } =>
  value === undefined ? {} : ({ [name]: value } as { [Key in Name]?: Value });

/**
 * The newest rows of the projects that a session sees: one question for each of its projects, so that the newest of other projects do not
 * take the places in its list. A session of the whole person asks once. The kernel has no cursor for these lists, so each question asks for
 * one row more than is shown, and the answer says when something was left out.
 */
export async function newestOf<T>(
  asked: { readonly grant: Grant; readonly project: string | undefined; readonly limit: number },
  timeOf: (row: T) => string,
  ask: (project: string | undefined, limit: number) => Promise<readonly T[]>,
): Promise<{ shown: T[]; has_more: boolean }> {
  const { grant, project, limit } = asked;
  const projects =
    grant.projects === null
      ? [project]
      : [...grant.projects].filter((one) => project === undefined || one === project);
  const found = (await Promise.all(projects.map((one) => ask(one, limit + 1)))).flat();
  found.sort((a, b) => Date.parse(timeOf(b)) - Date.parse(timeOf(a)));
  return { shown: found.slice(0, limit), has_more: found.length > limit };
}
