/**
 * What is never recorded (plan §9.2): password and payment fields, the secure input of the system, and windows on the block
 * list. Every event goes through here before it is written anywhere, and once more when a file is read, because a file is not
 * believed either. When something cannot be told, it is left out.
 */
import type { RecordedEvent } from "./events.ts";
import { label, plain, words } from "./words.ts";

/** What the person adds to the list. The entries that are there already cannot be taken away. */
export interface BlockList {
  /** Identifiers of applications, for example `com.example.diary`. */
  readonly apps: readonly string[];
  /** Words in the title of a window. */
  readonly titles: readonly string[];
}

const PASSWORD_APPS =
  /1password|agilebits|bitwarden|keepass|lastpass|dashlane|enpass|proton\.?pass|nordpass|roboform|strongbox|keepersecurity|keepermac|keychainaccess|com\.apple\.passwords|authenticator|authy/i;
/** The windows in which the system itself asks for a password. */
const SYSTEM_APPS = /securityagent|coreauth|localauthentication|loginwindow/i;
const BANK_APPS = /bank|τράπεζα|revolut|paypal|transferwise|com\.wise\b|\bn26\b|vivawallet/i;
/** Browsers whose every window is private. */
const PRIVATE_APPS = /torbrowser/i;
const BROWSERS =
  /safari|chrome|chromium|firefox|edgemac|brave|opera|vivaldi|thebrowser|duckduckgo|orion|browser/i;

const PROTECTED_TITLES = words(
  // Password managers.
  "1password|bitwarden|keepass\\w*|lastpass|dashlane|passwords|password manager|κωδικοι προσβασησ",
  // Banks.
  "bank|banking|e-?banking|winbank|eurobank|τραπεζα\\p{L}*|τραπεζ(?:εσ|ων|ικ\\p{L}+)|paypal|revolut",
  // Private windows.
  "private browsing|private window|incognito|inprivate|(?:ιδιωτικη|ανωνυμη) περιηγηση|ιδιωτικο παραθυρο",
);

const PASSWORD_FIELD = words(
  "passwords?|passwd|passphrase|passcode|pin|pin code|puk|otp|cvv2?|cvc2?|secret|token|api[ _-]?key",
  "(?:one[ -]time|security|verification|authentication|access) code|συνθηματικ\\p{L}*",
  // A code of a product or of a customer is no password. Every other one may be.
  "κωδικ(?:οσ|ου|ο|οι|ων|ουσ)(?! (?:του |τησ )?(?:προιον|πελατ|ειδουσ|παραγγελι|εργου|κρατησ|αποστολ|τιμολογι))",
);
const PAYMENT_FIELD = words(
  "(?:credit |debit )?card (?:number|no|holder|code|expiry)|name on card|expir(?:y|ation)(?: date)?|iban|swift|bic",
  "account number|αριθμοσ (?:καρτασ|λογαριασμου)|(?:κατοχοσ|ληξη|ημερομηνια ληξησ)(?: τησ)? καρτασ",
);
/** Clicks on these only put the cursor somewhere. */
export const TEXT_ROLES: ReadonlySet<string> = new Set(["text_field", "text_area", "combo_box"]);

/** The form of a card and of a key. Such a text is no input of a workflow, also when its field was marked. */
const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/;
const KEY =
  /-----BEGIN |\b(?:sk|pk|rk|ghp|gho|glpat|xox[a-z]|npm|hf|AKIA|AIza)[-_A-Za-z0-9]{16,}|\beyJ[\w-]{10,}\./;

/** The events that may be kept, with everything taken out of them that may not. */
export function sieved(
  events: readonly RecordedEvent[],
  inputs: readonly string[],
  more?: BlockList,
): RecordedEvent[] {
  const sieve = new Sieve(inputs, more);
  return events.flatMap((event) => sieve.take(event));
}

export class Sieve {
  readonly #inputs: ReadonlySet<string>;
  readonly #blockedApps: ReadonlySet<string>;
  readonly #blockedTitles: readonly string[];
  #app = { isBrowser: false, isBlocked: false };
  /** A browser is blocked until it has said what its window is. */
  #isWindowBlocked = false;
  #isSecure = false;
  /** The last thing that was kept is a gap. Two of them in a row say no more than one. */
  #isGap = false;

  constructor(inputs: readonly string[], more: BlockList = { apps: [], titles: [] }) {
    this.#inputs = new Set(inputs.map(fieldName));
    this.#blockedApps = new Set(more.apps.map((id) => id.toLowerCase()));
    this.#blockedTitles = more.titles.map(plain).filter((title) => title !== "");
  }

  take(event: RecordedEvent): RecordedEvent[] {
    const { at } = event;
    switch (event.type) {
      case "app": {
        const { id, name } = event;
        const isBrowser = BROWSERS.test(id);
        this.#app = { isBrowser, isBlocked: this.#blocksApp(id, name) };
        this.#isWindowBlocked = isBrowser;
        if (this.#app.isBlocked || this.#isSecure) return this.#gap(at);
        return this.#keep({ type: "app", at, id: label(id), name: label(name) });
      }
      case "window": {
        this.#isWindowBlocked = this.#blocksWindow(event.title, event.private);
        if (this.#isBlocked()) return this.#gap(at);
        const title = label(event.title ?? "");
        return this.#keep({ type: "window", at, title, private: event.private });
      }
      case "secure_input":
        this.#isSecure = event.on;
        return event.on ? this.#gap(at) : [];
      case "withheld":
        return this.#gap(at);
      case "end":
        return [{ type: "end", at }];
      default:
        return this.#isBlocked() ? this.#gap(at) : this.#action(event);
    }
  }

  #action(event: Extract<RecordedEvent, { type: "click" | "text" | "file" | "undo" | "redo" }>) {
    const { at } = event;
    if (event.type === "click") {
      if (TEXT_ROLES.has(event.role) && isProtectedField(event.name)) return [];
      return this.#keep({
        type: "click",
        at,
        role: label(event.role),
        name: label(event.name),
      });
    }
    if (event.type === "text") {
      const { field, kind } = event;
      if (kind === "password" || kind === "payment" || kind === "unknown") return this.#gap(at);
      if (isProtectedField(field)) return this.#gap(at);
      const isInput = event.value !== null && this.#inputs.has(fieldName(field));
      const value = isInput && !isSecret(event.value) ? label(event.value) : null;
      return this.#keep({ type: "text", at, field: label(field), kind, value });
    }
    if (event.type === "file") {
      const { action, path, to } = event;
      const target = to === undefined ? {} : { to: withoutHome(to) };
      return this.#keep({ type: "file", at, action, path: withoutHome(path), ...target });
    }
    return this.#keep({ type: event.type, at });
  }

  #isBlocked(): boolean {
    return this.#isSecure || this.#app.isBlocked || this.#isWindowBlocked;
  }

  #blocksApp(id: string, name: string): boolean {
    const isKnown = [PASSWORD_APPS, SYSTEM_APPS, BANK_APPS, PRIVATE_APPS].some(
      (apps) => apps.test(id) || apps.test(name),
    );
    return isKnown || this.#blockedApps.has(id.toLowerCase());
  }

  #blocksWindow(title: string | null, isPrivate: boolean | null): boolean {
    if (title === null || isPrivate === true) return true;
    if (this.#app.isBrowser && isPrivate !== false) return true;
    const text = plain(title);
    return PROTECTED_TITLES.test(text) || this.#blockedTitles.some((part) => text.includes(part));
  }

  #keep(event: RecordedEvent): RecordedEvent[] {
    this.#isGap = false;
    return [event];
  }

  #gap(at: string): RecordedEvent[] {
    if (this.#isGap) return [];
    this.#isGap = true;
    return [{ type: "withheld", at }];
  }
}

const isProtectedField = (name: string): boolean => {
  const text = plain(name).replace(/[*:]/g, "").trim();
  return PASSWORD_FIELD.test(text) || PAYMENT_FIELD.test(text);
};

const isSecret = (value: string): boolean => CARD.test(value) || KEY.test(value);

/** `Πελάτης:` and `ΠΕΛΑΤΗΣ *` are the same field. */
export const fieldName = (name: string): string =>
  plain(name)
    .replace(/[\s:*]+$/u, "")
    .replace(/^[\s*]+/u, "");

/** The home folder has the name of a person in it. */
const withoutHome = (path: string): string =>
  label(path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, "~"));
