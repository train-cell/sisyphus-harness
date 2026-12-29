/**
 * `plugin get ADDRESS [NAME]`, `plugin updates` and `plugin update NAME` (plan §12, §16.5): plugins that lie in a repository of git somewhere in the
 * net. The person says yes to the address first, git brings the files of one commit (`fetch.ts`), and from there on it is the one way of `plugin
 * add`, with its look, its kit and its question. The address and the commit are written down with the version in the store, so that `plugin updates`
 * knows where to look. It looks when the person calls it and at no other time.
 */
import { cpSync, existsSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { OrganError } from "@harness/organ-sdk";
import { INDEX_FILE, newsOf, openPlace, withdrawalOf } from "@harness/organ-sdk/hub";
import type { KernelClient } from "@harness/protocol";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { everySignInALine } from "../show/signs.ts";
import { type Company, readCompany } from "../work/company.ts";
import { addFrom } from "./add.ts";
import { addWords, aFact } from "./add-words.ts";
import {
  type Address,
  addressIn,
  type Fetched,
  fetched,
  isTagOrCommit,
  LIMITS,
  NotFetched,
  newestAt,
} from "./fetch.ts";
import { type GetWords, getWords } from "./get-words.ts";
import { isInside, lookIntoPlace, pluginIn } from "./hub.ts";
import { hubWords } from "./hub-words.ts";
import { withoutOrders } from "./repeat.ts";
import { type From, type InTheStore, inTheStore, type Live, standingIn } from "./standing.ts";
import { isFolder } from "./version.ts";

export async function getFrom(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = getWords(languageOf(io.env));
  const [typed = "", said] = given.places;
  const name = said?.normalize("NFC");
  const refuse = (code: string, text: string): ExitCode => {
    output.result({ refused: code, address: typed }, () => look.warn(everySignInALine(text)));
    return EXIT.invalidRequest;
  };
  const address = addressIn(typed);
  if (address === null) return refuse("ERR_ADDRESS", words.noAddress);
  const at = atIn(given, words);
  const to = typeof given.options.to === "string" ? resolve(io.cwd, given.options.to) : null;
  if (to !== null && existsSync(to)) return refuse("ERR_FOLDER", words.isThere(to));
  if (to !== null && !isFolder(dirname(to)))
    return refuse("ERR_NO_FOLDER", addWords(languageOf(io.env)).noFolder(dirname(to)));
  if (to !== null && (await isInside(dirname(to), kernel.appHome)))
    return refuse("ERR_IN_HOME", addWords(languageOf(io.env)).inHome(to));
  const company = await companyFor(address, kernel.appHome, words);

  output.note(words.asks(address, at));
  if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
  if (!(await askYes(io, words.question, words.unchanged))) throw new PersonNeeded(words.unchanged);

  const found = await fetched(address, { at, company, signal: io.interrupted }).catch(
    inWordsOf(words, address, at),
  );
  try {
    const from: From = { address: address.text, commit: found.commit };
    output.note(look.quiet(`· ${words.got(found.files, found.commit)}`));
    if (found.others.length > 0)
      output.note(look.warn(aFact(`! ${words.others(found.others.join(", "))}`, look.width)));
    const folder = to === null ? found.folder : movedTo(found.folder, to);
    if (to !== null) output.note(look.quiet(everySignInALine(`· ${words.keptIn(to)}`)));
    if (name === undefined && existsSync(join(folder, INDEX_FILE)))
      return await lookIntoPlace(invocation, {
        ...{ typed, folder, name },
        next: words.chooseIn(address.text),
        from,
      });
    return await addFrom(invocation, { typed, folder, name, from, isKept: to !== null });
  } finally {
    found.remove();
  }
}

/** One commit that lies in two places is asked for once. */
class Asked {
  readonly #newest = new Map<string, Promise<string>>();
  readonly #found = new Map<string, Promise<Fetched>>();
  readonly #with: { readonly company: Company; readonly signal: AbortSignal };

  constructor(company: Company, signal: AbortSignal) {
    this.#with = { company, signal };
  }

  newest(address: Address): Promise<string> {
    return this.#once(this.#newest, address, () => newestAt(address, this.#with));
  }
  files(address: Address, at: string): Promise<Fetched> {
    return this.#once(this.#found, address, () => fetched(address, { at, ...this.#with }));
  }
  async remove(): Promise<void> {
    for (const one of await Promise.allSettled(this.#found.values()))
      if (one.status === "fulfilled") one.value.remove();
  }

  #once<T>(known: Map<string, Promise<T>>, { text }: Address, ask: () => Promise<T>): Promise<T> {
    const found = known.get(text) ?? ask();
    known.set(text, found);
    return found;
  }
}

/** What the place of a plugin in use has now. */
interface Looked {
  readonly id: string;
  readonly in_use: string;
  readonly address: string;
  readonly commit: string;
  /** Null when it could not be asked. */
  readonly newest: string | null;
  /** `gone`: the place has it no more, or in a form that cannot be taken. */
  readonly step: "same" | "newer" | "older" | "other_files" | "gone" | "failed";
  readonly version: string | null;
  readonly withdrawn: string | null;
  readonly why: string | null;
}

export async function lookForUpdates(invocation: Invocation): Promise<ExitCode> {
  const { io, output, kernel, look } = invocation;
  const words = getWords(languageOf(io.env));
  const system = await kernel.system();
  const store = await inTheStore(system);
  const mine: { id: string; live: Live; from: From }[] = [];
  for (const id of [...store.live.keys()].toSorted()) {
    const live = await standingIn(store, system, kernel.appHome, id);
    if (live.is === "live" && live.from !== null) mine.push({ id, live, from: live.from });
  }
  const asked = new Asked(await readCompany(kernel.appHome), io.interrupted);
  const looked: Looked[] = [];
  try {
    for (const { id, live, from } of mine) {
      output.note(look.quiet(everySignInALine(`· ${words.asking(from.address)}`)));
      looked.push(await lookedAt(invocation, store, asked, { id, live, from }));
    }
  } finally {
    await asked.remove();
  }
  const isNew = looked.some(({ step }) => !["same", "gone", "failed"].includes(step));
  output.result(withoutOrders({ plugins: looked }), () =>
    looked.length === 0
      ? words.noneFromThere
      : [
          ...looked.flatMap((one) =>
            updateLines(words, hubWords(languageOf(io.env)).said, one).map((line) =>
              aFact(line, look.width),
            ),
          ),
          ...(isNew ? ["", words.updateNext] : []),
        ].join("\n"),
  );
  return looked.some(({ step }) => step === "failed") ? EXIT.unavailable : EXIT.success;
}

async function lookedAt(
  { io, kernel }: Invocation,
  store: InTheStore,
  asked: Asked,
  { id, live, from }: { readonly id: string; readonly live: Live; readonly from: From },
): Promise<Looked> {
  const words = getWords(languageOf(io.env));
  const { version } = live.manifest;
  const about = { id, in_use: version, ...from, withdrawn: null, why: null };
  const address = addressIn(from.address);
  // What the store has written down was looked at then. A home of somebody else can hold another word.
  if (address === null)
    return { ...about, newest: null, step: "failed", version: null, why: words.noAddress };
  try {
    await companyFor(address, kernel.appHome, words);
    const newest = await asked.newest(address);
    if (newest === from.commit) return { ...about, newest, step: "same", version };
    const { folder } = await asked.files(address, newest);
    const place = openPlace(folder);
    const withdrawn = withdrawalOf(place.index?.withdrawn ?? [], live)?.why ?? null;
    try {
      const plugin = pluginIn(hubWords(languageOf(io.env)), folder, id, store);
      if (plugin.manifest.organ_id !== id) throw new OrganError("ERR_NOT_LISTED", id);
      const { step } = newsOf(live, plugin);
      return { ...about, newest, step, version: plugin.manifest.version, withdrawn };
    } catch (error) {
      if (!(error instanceof OrganError)) throw error;
      return { ...about, newest, step: "gone", version: null, withdrawn, why: error.message };
    }
  } catch (error) {
    if (error instanceof OrganError)
      return { ...about, newest: null, step: "gone", version: null, why: error.message };
    if (error instanceof NotFetched)
      return { ...about, ...FAILED, why: whyIn(words, address, null, error) };
    if (error instanceof UsageError) return { ...about, ...FAILED, why: error.message };
    throw error;
  }
}

const FAILED = { newest: null, step: "failed", version: null } as const;

function updateLines(words: GetWords, said: (text: string) => string, one: Looked): string[] {
  const { id, in_use, step, version, why, withdrawn, newest, commit } = one;
  const line =
    step === "failed"
      ? words.failed(id, why ?? "")
      : step === "gone"
        ? words.gone(id, in_use, said(why ?? ""))
        : step === "same"
          ? (newest === commit ? words.same : words.otherCommit)(id, in_use)
          : words.step(id, step, in_use, version ?? "?");
  return [line, ...(withdrawn === null ? [] : [words.withdrawn(id, in_use, said(withdrawn))])];
}

export async function updateOne(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = getWords(languageOf(io.env));
  const [id = ""] = given.places;
  const refuse = (code: string, text: string): ExitCode => {
    output.result({ refused: code, id }, () => look.warn(everySignInALine(text)));
    return EXIT.invalidRequest;
  };
  const at = atIn(given, words);
  const system: KernelClient = await kernel.system();
  const store = await inTheStore(system);
  const live = await standingIn(store, system, kernel.appHome, id);
  if (live.is !== "live") return refuse("ERR_NOT_FOUND", words.notInUse(id));
  const { from } = live;
  const address = from === null ? null : addressIn(from.address);
  if (from === null || address === null) return refuse("ERR_NO_ADDRESS", words.notFromThere(id));
  const company = await companyFor(address, kernel.appHome, words);
  output.note(look.quiet(everySignInALine(`· ${words.asking(address.text)}`)));
  const options = { company, signal: io.interrupted };
  const wish = at ?? (await newestAt(address, options).catch(inWordsOf(words, address, at)));
  if (wish === from.commit) {
    output.result({ id, updated: false, commit: wish }, () => words.nothingNew(id, wish));
    return EXIT.success;
  }
  const found = await fetched(address, { at: wish, ...options }).catch(
    inWordsOf(words, address, at),
  );
  try {
    output.note(look.quiet(`· ${words.got(found.files, found.commit)}`));
    return await addFrom(invocation, {
      ...{ typed: address.text, folder: found.folder, isKept: false },
      name: existsSync(join(found.folder, INDEX_FILE)) ? id : undefined,
      from: { address: address.text, commit: found.commit },
      update: { id, live },
    });
  } finally {
    found.remove();
  }
}

function atIn(given: Invocation["given"], words: GetWords): string | null {
  const { at } = given.options;
  if (typeof at !== "string") return null;
  if (!isTagOrCommit(at)) throw new UsageError(words.wrongAt);
  return at;
}

/** Nobody goes around a proxy that is written down, and git gives ssh none. */
async function companyFor(address: Address, appHome: string, words: GetWords): Promise<Company> {
  const company = await readCompany(appHome);
  if (company.proxy !== undefined && !address.text.startsWith("https://"))
    throw new UsageError(words.aroundProxy(address.host));
  return company;
}

const whyIn = (
  words: GetWords,
  { host }: Address,
  at: string | null,
  { why, detail }: NotFetched,
): string => {
  const most = words.most(LIMITS.bytes >> 20, LIMITS.files);
  return everySignInALine(words.why[why](host, why === "no_such" ? (at ?? "HEAD") : detail, most));
};

/** The same error, with words for the person. */
const inWordsOf =
  (words: GetWords, address: Address, at: string | null) =>
  (error: unknown): never => {
    if (!(error instanceof NotFetched)) throw error;
    const told = `${whyIn(words, address, at, error)}. ${words.nothingKept}`;
    throw new NotFetched(error.why, told);
  };

/** To the folder that the person has named. Another disk takes a copy. */
function movedTo(folder: string, to: string): string {
  try {
    renameSync(folder, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(folder, to, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
    });
  }
  return to;
}
