/**
 * From events to what the person really did. A look at another window, a notification, a double click and what was taken back
 * leave no step. What nobody can decide from the events alone keeps a doubt, and the draft asks about it.
 */
import type { FieldKind, FileAction, RecordedEvent } from "./events.ts";
import { TEXT_ROLES } from "./protect.ts";

export type Did =
  | { readonly type: "click"; readonly role: string; readonly name: string }
  | { readonly type: "text"; readonly field: string; readonly kind: FieldKind }
  | {
      readonly type: "file";
      readonly action: FileAction;
      readonly path: string;
      readonly to?: string;
    }
  /** `isHere`: it was in the window of the action. Otherwise it may have been in one that is never recorded. */
  | { readonly type: "withheld"; readonly isHere: boolean };

export interface Action {
  readonly app: string;
  readonly appId: string;
  readonly window: string;
  readonly at: number;
  readonly did: Did;
  /** How many times the same thing was clicked, one after the other and not as a double click. */
  readonly times: number;
  /** An undo came after this click, and nobody can say whether it took back the click. */
  readonly isUndone: boolean;
  /** The file had another name in another round. */
  readonly varies: boolean;
}

export interface Done {
  readonly actions: readonly Action[];
  /** An undo took back something from before the recording. */
  readonly hasStrayUndo: boolean;
  /** The window at the end, when it changed after the last action. */
  readonly after: { readonly app: string; readonly appId: string; readonly window: string } | null;
}

/** Programs of the system that come to the front by themselves, or on the way to another one. */
const BESIDE =
  /notificationcenter|usernotification|controlcenter|systemuiserver|com\.apple\.dock\b|spotlight/i;
/** Two clicks within this time are a double click or a nervous finger. */
const DOUBLE_CLICK_MS = 1_000;

export function whatWasDone(events: readonly RecordedEvent[]): Done {
  const actions: Action[] = [];
  let undone: Action[] = [];
  let hasStrayUndo = false;
  let app = { name: "", id: "" };
  let window = "";
  let hasNewWindow = false;
  let isSameWindow = false;

  const here = () => ({ app: app.name, appId: app.id, window });
  const add = (did: Did, at: number) => {
    const last = actions.at(-1);
    undone = [];
    hasNewWindow = false;
    if (did.type === "text" && isWritten(actions, did.field, app.id, window)) return;
    // Two gaps in a row are one, wherever they were.
    if (did.type === "withheld" && last?.did.type === "withheld") return;
    // Nothing came to the front between the gap and this, so the gap was in this window too.
    if (last?.did.type === "withheld" && isSameWindow) {
      actions[actions.length - 1] = { ...last, ...here(), did: { type: "withheld", isHere: true } };
    }
    if (last !== undefined && last.appId === app.id && isSame(last.did, did)) {
      if (did.type === "click") {
        const isDouble = at - last.at <= DOUBLE_CLICK_MS;
        actions[actions.length - 1] = { ...last, at, times: last.times + (isDouble ? 0 : 1) };
      }
      return;
    }
    actions.push({ ...here(), at, did, times: 1, isUndone: false, varies: false });
  };

  const undo = () => {
    const index = actions.findLastIndex(
      (action) => action.appId === app.id && action.did.type !== "withheld",
    );
    const action = actions[index];
    if (action === undefined) hasStrayUndo = true;
    else if (action.did.type === "click") actions[index] = { ...action, isUndone: true };
    else undone.push(...actions.splice(index, 1));
  };

  for (const event of events) {
    const at = Date.parse(event.at);
    if (event.type === "app" || event.type === "window") isSameWindow = false;
    if (event.type === "app") {
      app = event;
      window = "";
      continue;
    }
    if (event.type === "window") {
      if (!BESIDE.test(app.id)) hasNewWindow = true;
      window = event.title ?? "";
      continue;
    }
    if (event.type === "withheld") {
      add({ type: "withheld", isHere: false }, at);
      isSameWindow = true;
    }
    if (BESIDE.test(app.id)) continue;
    switch (event.type) {
      case "click":
        // The text that follows says which field it was.
        if (!TEXT_ROLES.has(event.role)) {
          add({ type: "click", role: event.role, name: event.name }, at);
        }
        break;
      case "text":
        add({ type: "text", field: event.field, kind: event.kind }, at);
        break;
      case "file": {
        const { action, path, to } = event;
        add({ type: "file", action, path, ...(to === undefined ? {} : { to }) }, at);
        break;
      }
      case "undo":
        undo();
        break;
      case "redo":
        actions.push(...undone.splice(-1));
        break;
    }
  }
  const isElsewhere = BESIDE.test(app.id) || window === "";
  const after = hasNewWindow && !isElsewhere ? { app: app.name, appId: app.id, window } : null;
  return { actions, hasStrayUndo, after: isNews(after, actions.at(-1)) ? after : null };
}

/** A window says something about the end only when it is another one than the one of the last action. */
const isNews = (after: Done["after"], last: Action | undefined): boolean =>
  after !== null &&
  last !== undefined &&
  after.appId === last.appId &&
  after.window !== last.window;

/** Whether the same field was already filled in, with nothing but other fields since then. */
function isWritten(
  actions: readonly Action[],
  field: string,
  appId: string,
  window: string,
): boolean {
  for (const action of actions.toReversed()) {
    if (action.did.type !== "text" || action.appId !== appId || action.window !== window) break;
    if (action.did.field === field) return true;
  }
  return false;
}

const isSame = (one: Did, two: Did): boolean => keyOf(one) === keyOf(two);

/** What makes two things the same step. */
function keyOf(did: Did, withPaths = true): string {
  if (did.type === "click") return JSON.stringify(["click", did.role, did.name]);
  if (did.type === "text") return JSON.stringify(["text", did.field]);
  if (did.type === "withheld") return "withheld";
  const paths = withPaths ? [did.path, did.to ?? null] : [];
  return JSON.stringify(["file", did.action, ...paths]);
}

export interface Rounds {
  /** The place of the first action of the round, and how many it has. */
  readonly first: number;
  readonly length: number;
  readonly count: number;
}

/** The same steps again and again are one round. A single step that comes again was looked at before. */
export function oneRound(all: readonly Action[]): { actions: Action[]; rounds: Rounds[] } {
  const actions = [...all];
  const rounds: Rounds[] = [];
  const keys = () => actions.map((action) => `${action.appId} ${keyOf(action.did, false)}`);
  for (let first = 0; first < actions.length; first++) {
    for (let length = 2; first + 2 * length <= actions.length; length++) {
      let count = 1;
      while (repeats(keys(), first, length)) {
        for (const [index, again] of actions.splice(first + length, length).entries()) {
          const kept = actions[first + index];
          if (kept !== undefined && !isSame(kept.did, again.did)) {
            actions[first + index] = { ...kept, varies: true };
          }
        }
        count++;
      }
      if (count === 1) continue;
      rounds.push({ first, length, count });
      first += length - 1;
      break;
    }
  }
  return { actions, rounds };
}

function repeats(keys: readonly string[], first: number, length: number): boolean {
  if (first + 2 * length > keys.length) return false;
  return keys
    .slice(first, first + length)
    .every((key, index) => key === keys[first + length + index]);
}
