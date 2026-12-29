/**
 * The filters of the history list, and what they ask the kernel. They stand in the address behind `#`, so a reload keeps them. This
 * file touches neither `window` nor `import.meta`: it is tested without a browser.
 */

export interface Filters {
  readonly project: string;
  readonly branch: string;
  /** How a run ended, as the kernel names it; empty for every way. */
  readonly ends: string;
  /** A day of this computer's clock, `2026-12-23`; empty for no lower limit. */
  readonly from: string;
  /** A day, included in the list; empty for no upper limit. */
  readonly to: string;
  /** Words that were said in a conversation. When they are given the list is the search. */
  readonly words: string;
  /** One conversation, by its ID: a place that the search has found leads to its runs. It is no field of the form. */
  readonly session: string;
  /** Empty: what the person has asked for, as `history` in the terminal. `all`: also the jobs, and what the harness tries for itself. */
  readonly whose: "" | "all";
}

export const NO_FILTERS: Filters = {
  project: "",
  branch: "",
  ends: "",
  from: "",
  to: "",
  words: "",
  session: "",
  whose: "",
};

/** The ways a run can end, in the order the list offers them. */
export const ENDS = ["succeeded", "failed", "cancelled", "budget_exhausted"] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The filters that an address holds. Words that the kernel does not know are dropped, and nothing else is refused. */
export function filtersOf(hash: string): Filters {
  const found = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const ends = found.get("ends") ?? "";
  return {
    project: found.get("project") ?? "",
    branch: found.get("branch") ?? "",
    ends: (ENDS as readonly string[]).includes(ends) ? ends : "",
    from: found.get("from") ?? "",
    to: found.get("to") ?? "",
    words: found.get("words") ?? "",
    session: found.get("session") ?? "",
    whose: found.get("whose") === "all" ? "all" : "",
  };
}

/** The address behind `#` for some filters. Empty filters leave no word in it. */
export function hashOf(filters: Filters): string {
  const found = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== "") found.set(key, value);
  }
  const text = found.toString();
  return text === "" ? "" : `#${text}`;
}

/** The day of this computer's clock, when the text is a day that exists. */
export function isDay(text: string): boolean {
  if (!DAY.test(text)) return false;
  const [year, month, day] = text.split("-").map(Number);
  const asked = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return asked.getUTCMonth() === (month ?? 1) - 1 && asked.getUTCDate() === day;
}

/** The first moment of a day of this computer's clock, in the form the kernel reads. */
export function startOf(day: string): string {
  return new Date(`${day}T00:00:00`).toISOString();
}

/** The first moment of the day after one, so that the day itself is in the list. */
export function startAfter(day: string): string {
  const next = new Date(`${day}T00:00:00`);
  next.setDate(next.getDate() + 1);
  return next.toISOString();
}

/** What is wrong with the filters that a person has written, or none. */
export function problemsOf(filters: Filters): { readonly from: boolean; readonly to: boolean } {
  return {
    from: filters.from !== "" && !isDay(filters.from),
    to: filters.to !== "" && !isDay(filters.to),
  };
}

/** The address of the kernel's answer for these filters: the search when there are words, the list of runs otherwise. */
export function pathOf(filters: Filters): string {
  const found = new URLSearchParams();
  const branch = filters.branch.trim();
  if (filters.project.trim() !== "") found.set("project_id", filters.project.trim());
  if (branch !== "") found.set("branch", branch);
  if (filters.ends !== "") found.set("outcome", filters.ends);
  if (filters.from !== "" && isDay(filters.from)) found.set("since", startOf(filters.from));
  if (filters.to !== "" && isDay(filters.to)) found.set("until", startAfter(filters.to));
  if (filters.session !== "") found.set("session_id", filters.session);
  if (filters.words.trim() !== "") {
    found.set("q", filters.words.trim());
    return `/sessions/search?${found.toString()}`;
  }
  // Of one conversation there is everything, whoever has begun it: the person has asked for exactly this one.
  if (filters.whose === "" && filters.session === "") found.set("origin_id", "user");
  return `/runs?${found.toString()}`;
}

/** The day, of this computer's clock, on which a moment falls, as `2026-12-23`. */
export function dayOf(moment: string): string {
  const at = new Date(moment);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Runs in the order they came, in groups of the day on which each one began. */
export function groupDays<Run extends { readonly created_at: string }>(
  runs: readonly Run[],
): readonly { readonly day: string; readonly runs: readonly Run[] }[] {
  const groups: { day: string; runs: Run[] }[] = [];
  for (const run of runs) {
    const day = dayOf(run.created_at);
    const last = groups.at(-1);
    if (last !== undefined && last.day === day) last.runs.push(run);
    else groups.push({ day, runs: [run] });
  }
  return groups;
}
