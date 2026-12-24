/**
 * Where other people write: mail, chats and notifications. The titles, names and fields there are the names of people and what
 * they say, so only the words that the program itself brings along are kept. Everything that is not on these lists is dropped,
 * and the draft asks the person for it.
 */
import { sameName, words } from "./words.ts";

const APPS =
  /mobilesms|com\.apple\.(?:mail|ichat|facetime)|notificationcenter|usernotification|whatsapp|telegram|whispersystems|viber|slack|discord|teams|outlook|thunderbird|airmail|readdle.*spark|skype|zoom\.us|messenger|wechat|mattermost|mimestream|superhuman|protonmail/i;
const NAMES = words(
  "mail|e-?mail|messages?|imessage|facetime|whatsapp|telegram|viber|slack|discord|teams|outlook|thunderbird|airmail",
  "skype|messenger|wechat|mattermost|mimestream|superhuman|notification cent(?:er|re)",
  "μηνυματα|αλληλογραφια|κεντρο (?:ειδοποιησεων|γνωστοποιησεων)",
);
/** These are ordinary words too, so nothing else may stand beside them. */
const SHORT_NAMES = whole("signal|spark|zoom|line|element|chat");
/** Pages with messages, by the title of the window. */
const PAGES = words(
  "g?mail|e-?mail|webmail|outlook|inbox|messages|chat|whatsapp|telegram|messenger|slack|discord|microsoft teams|viber|skype",
  "facebook|instagram|linkedin|εισερχομενα|μηνυματα",
);

export const isMessageApp = (id: string, name: string): boolean =>
  APPS.test(id) || NAMES.test(sameName(name)) || SHORT_NAMES.test(sameName(name));
export const isMessagePage = (title: string): boolean => PAGES.test(sameName(title));

/** What such a program calls its own windows. A subject or a name may follow, and it is cut off. */
const TITLES = new RegExp(
  `^(?:${[
    "inbox|sent|drafts?|outbox|trash|junk|spam|archive|new message|new e-?mail|compose",
    "εισερχομενα|απεσταλμενα|προχειρα|εξερχομενα|καδοσ|ανεπιθυμητα|αρχειο|νεο μηνυμα|νεο e-?mail|συνταξη",
  ].join("|")})(?=$| ?[–—(|-] ?)`,
  "u",
);

/** The part of a title that is no word of a person. Empty when there is none. */
export function ownTitle(title: string): string {
  const line = title.normalize("NFC").replace(/\s+/gu, " ").trim();
  const known = TITLES.exec(sameName(line))?.[0] ?? "";
  return [...line].slice(0, [...known].length).join("");
}

const BUTTONS = whole(
  "new|send|send now|send later|reply|reply all|forward|compose|new message|new e-?mail|attach|attach files?|add attachment",
  "archive|delete|move|flag|save|save draft|search|filter|cancel|ok|done|close|add|edit|print|download|open|next|back",
  "νεο|αποστολη|αποστολη τωρα|απαντηση|απαντηση σε ολουσ|προωθηση|συνταξη|νεο μηνυμα|επισυναψη|επισυναψη αρχειου|αρχειοθετηση",
  "διαγραφη|μετακινηση|αποθηκευση|αποθηκευση προχειρου|αναζητηση|φιλτρο|ακυρωση|εντάξει|τελοσ|κλεισιμο|προσθηκη",
  "επεξεργασια|εκτυπωση|ληψη|ανοιγμα|επομενο|πισω",
);
const FIELDS = whole(
  "to|cc|bcc|from|subject|message|message body|body|search|προσ|κοιν(?:οποιηση)?|κρυφη κοινοποιηση|απο|θεμα|μηνυμα|κειμενο|αναζητηση",
);
/** Menus are written by whoever made the program. */
const MENUS: ReadonlySet<string> = new Set(["menu", "menu_item"]);

export const isOwnButton = (role: string, name: string): boolean =>
  MENUS.has(role) || BUTTONS.test(bare(name));
export const isOwnField = (name: string): boolean => FIELDS.test(bare(name));

const bare = (name: string): string => sameName(name).replace(/[\s:*….]+$/u, "");
function whole(...alternatives: string[]): RegExp {
  return new RegExp(`^(?:${alternatives.map(sameName).join("|")})$`, "u");
}
