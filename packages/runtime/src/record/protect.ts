/**
 * What is never recorded (plan §9.2): password and payment fields, the secure input of the system, windows on the block list,
 * and the words of other people. Every event goes through here before it is written anywhere, and once more when a file is
 * read, because a file is not believed either. When something cannot be told, it is left out.
 */
import type { RecordedEvent } from "./events.ts";
import { isMessageApp, isMessagePage, isOwnButton, isOwnField, ownTitle } from "./messages.ts";
import { label, sameName, words } from "./words.ts";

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
  /safari|chrome|chromium|firefox|edgemac|microsoft edge|\bbrave\b|\bopera(?:software)?\b|vivaldi|thebrowser|duckduckgo|\borion\b|kagi|waterfox|librewolf|palemoon|seamonkey|browser/i;

const PROTECTED_TITLES = words(
  // Password managers.
  "1password|bitwarden|keepass\\w*|lastpass|dashlane|passwords|password manager|κωδικοι προσβασησ",
  // Banks.
  "bank|banking|e-?banking|winbank|eurobank|τραπεζα\\p{L}*|τραπεζ(?:εσ|ων|ικ\\p{L}+)|paypal|revolut",
  // Private windows.
  "private browsing|private window|incognito|inprivate|(?:ιδιωτικη|ανωνυμη) περιηγηση|ιδιωτικο παραθυρο",
);

const PASSWORD_FIELD = words(
  "passwords?|passwd|pwd|passphrase|passcode|pin|pin code|puk|otp|cvv2?|cvc2?|secret|token|(?:api|private|secret|recovery)[ _-]?key",
  "(?:one[ -]time|security|verification|authentication|access|recovery|2fa|sms) code|(?:recovery|seed) phrase|συνθηματικ\\p{L}*",
  "κωδ\\.? ?προσβασησ",
  // A code of a product or of a customer is no password. Every other one may be.
  "κωδικ(?:οσ|ου|ο|οι|ων|ουσ)(?! (?:του |τησ )?(?:προιον|πελατ|ειδουσ|παραγγελι|εργου|κρατησ|αποστολ|τιμολογι))",
);
const PAYMENT_FIELD = words(
  "(?:credit |debit )?card (?:number|no|holder|code|expiry)|name on card|expir(?:y|ation)(?: date)?|iban|swift|bic",
  "account number|αριθμοσ (?:καρτασ|λογαριασμου)|(?:κατοχοσ|ληξη|ημερομηνια ληξησ)(?: τησ)? καρτασ",
);
/** Clicks on these only put the cursor somewhere. */
export const TEXT_ROLES: ReadonlySet<string> = new Set(["text_field", "text_area", "combo_box"]);
/**
 * What a program offers to click has a name that its maker gave it. The name of everything else, such as a row, a picture or a
 * text, is what somebody has written there.
 */
const NAMED_ROLES: ReadonlySet<string> = new Set([
  ...TEXT_ROLES,
  ...["button", "menu", "menu_item", "link", "check_box", "radio_button", "tab"],
]);
/** A longer one is a whole message on a button. */
const LONGEST_NAME = 80;

/** The form of a card, of a bank account and of a key. No name has it, and no input of a workflow, also when its field was marked. */
const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/;
const ACCOUNT = /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]){11,30}\b/;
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
  #app = { isBrowser: false, isBlocked: false, isMessages: false };
  /** A page with messages in a browser. */
  #isMessagePage = false;
  /** Where the person is, as long as nobody has been told because of a gap. */
  #place: RecordedEvent[] = [];
  /** A browser is blocked until it has said what its window is. */
  #isWindowBlocked = false;
  #isSecure = false;
  /** The last thing that was kept is a gap. Two of them in a row say no more than one. */
  #isGap = false;

  constructor(inputs: readonly string[], more: BlockList = { apps: [], titles: [] }) {
    this.#inputs = new Set(inputs.map(fieldName));
    this.#blockedApps = new Set(more.apps.map((id) => id.toLowerCase()));
    this.#blockedTitles = more.titles.map(sameName).filter((title) => title !== "");
  }

  take(event: RecordedEvent): RecordedEvent[] {
    const { at } = event;
    switch (event.type) {
      case "app": {
        const { id, name } = event;
        const isBrowser = BROWSERS.test(id) || BROWSERS.test(name);
        const isMessages = isMessageApp(id, name);
        this.#app = { isBrowser, isBlocked: this.#blocksApp(id, name), isMessages };
        this.#isWindowBlocked = isBrowser;
        this.#isMessagePage = false;
        this.#place = [];
        if (this.#app.isBlocked) return this.#gap(at);
        const kept: RecordedEvent = { type: "app", at, id: nameOf(id), name: nameOf(name) };
        // A browser that has not said yet what its window is has a gap after it, and not before.
        return this.#isSecure ? this.#later(kept) : this.#keep(kept);
      }
      case "window": {
        const { title, private: isPrivate } = event;
        this.#isWindowBlocked = this.#blocksWindow(title, isPrivate);
        this.#isMessagePage = this.#app.isBrowser && isMessagePage(title ?? "");
        this.#place = this.#place.filter((one) => one.type === "app");
        if (this.#app.isBlocked || this.#isWindowBlocked) return this.#gap(at);
        const own = this.#isMessages() ? ownTitle(title ?? "") : (title ?? "");
        const kept: RecordedEvent = {
          type: "window",
          at,
          title: nameOf(own),
          private: isPrivate,
        };
        return this.#isSecure ? this.#later(kept) : this.#keep(kept);
      }
      case "secure_input": {
        this.#isSecure = event.on;
        if (event.on) return this.#gap(at);
        const place = this.#place.splice(0).map((one) => ({ ...one, at }));
        if (place.length > 0) this.#isGap = false;
        return place;
      }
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
      const { role, name } = event;
      return this.#keep({ type: "click", at, role: label(role), name: this.#clicked(role, name) });
    }
    if (event.type === "text") {
      const { field, kind } = event;
      if (kind === "password" || kind === "payment" || kind === "unknown") return this.#gap(at);
      if (isProtectedField(field)) return this.#gap(at);
      const isInput = event.value !== null && this.#inputs.has(fieldName(field));
      const value = isInput && !isSecret(event.value) ? label(event.value) : null;
      const isKnown =
        !this.#isMessages() || this.#inputs.has(fieldName(field)) || isOwnField(field);
      return this.#keep({ type: "text", at, field: isKnown ? nameOf(field) : "", kind, value });
    }
    if (event.type === "file") {
      const { action, path, to } = event;
      if (isSecret(path) || (to !== undefined && isSecret(to))) return this.#gap(at);
      const target = to === undefined ? {} : { to: withoutHome(to) };
      return this.#keep({ type: "file", at, action, path: withoutHome(path), ...target });
    }
    return this.#keep({ type: event.type, at });
  }

  /** The name of what was clicked, or nothing when somebody else may have written it. */
  #clicked(role: string, name: string): string {
    if (!NAMED_ROLES.has(role) || [...name].length > LONGEST_NAME) return "";
    if (!this.#isMessages()) return nameOf(name);
    const isOwn = TEXT_ROLES.has(role) ? isOwnField(name) : isOwnButton(role, name);
    return isOwn ? nameOf(name) : "";
  }

  #isMessages(): boolean {
    return this.#app.isMessages || this.#isMessagePage;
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
    const text = sameName(title);
    return PROTECTED_TITLES.test(text) || this.#blockedTitles.some((part) => text.includes(part));
  }

  #later(event: RecordedEvent): RecordedEvent[] {
    this.#place.push(event);
    return [];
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
  const text = sameName(name).replace(/[*:]/g, "").trim();
  return PASSWORD_FIELD.test(text) || PAYMENT_FIELD.test(text);
};

const isSecret = (value: string): boolean =>
  CARD.test(value) || ACCOUNT.test(value) || KEY.test(value);
const nameOf = (text: string): string => (isSecret(text) ? "" : label(text));

/** `Πελάτης:` and `ΠΕΛΑΤΗΣ *` are the same field. */
export const fieldName = (name: string): string =>
  sameName(name)
    .replace(/[\s:*]+$/u, "")
    .replace(/^[\s*]+/u, "");

/** The home folder has the name of a person in it. */
const withoutHome = (path: string): string =>
  label(path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, "~"), LONGEST_PATH);
/** A path that is cut off leads nowhere. macOS knows no longer one. */
const LONGEST_PATH = 1_024;
