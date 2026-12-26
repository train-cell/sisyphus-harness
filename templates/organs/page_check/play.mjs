// Plays one page: a small document of its own, the scripts of the page in it, and then a hand that uses every control. `node:vm` is no wall. It
// only keeps the names of the page apart from the ones of this program. The walls are those of the sandbox in which the kernel starts the
// whole plugin: no network, no other file, no other program. Still nothing of this program is given to the page, and nothing that the page
// makes is looked at from here: with either of them a page could write the answer of this check itself.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { types } from "node:util";
import vm from "node:vm";

/** One step of the page takes at most this many milliseconds, everything together the other one. */
const STEP = 1_000;
const WHOLE = 8_000;
const MANY = { controls: 100, timers: 2_000, rounds: 3 };
const NAMES = "first strangers read rules tree events looks element window hands close last".split(
  " ",
);
// The page may put other things under these names, so every part keeps the first ones for itself.
const OWN =
  "Object, Array, String, Number, Boolean, Symbol, Map, Set, WeakMap, RegExp, Proxy, Reflect, Promise, Error, Date, JSON, Math";
const PARTS = NAMES.map((name) => {
  const text = readFileSync(new URL(`./${name}.js`, import.meta.url), "utf8");
  return new vm.Script(`"use strict"; ((${OWN}) => { ${text}\n})(${OWN});`, {
    filename: `${name}.js`,
  });
});

// The second wall. A thing of this program is not given to the page, and the only one that it could make is refused before it starts. Should a
// page come to one after all, no word above it makes a program from a text, so none leads to `process`, and nothing under the answer changes.
for (const one of [() => {}, async () => {}, function* () {}, async function* () {}])
  Object.defineProperty(Object.getPrototypeOf(one), "constructor", { value: undefined });
PARTS[NAMES.indexOf("close")].runInThisContext();

export const refuse = (code, text) => Object.assign(new Error(text), { code });

const KINDS = ["TypeError", "ReferenceError", "SyntaxError", "RangeError"];
/** What the page itself has thrown. Its words may be those of a stranger, so only the kind and the line are told. */
const fallen = (name, place, missing = null) => {
  const why = missing === null ? "" : `: this check does not know ${missing}`;
  const kind = KINDS.find((one) => one === name) ?? "an error";
  return refuse("ERR_PAGE_SCRIPT", `${kind}${place}${why}`);
};

/** Whether `vm` has ended the script. Asked in this way, no code of the page starts, whatever it has thrown. */
const isTimeOver = (error) =>
  types.isNativeError(error) &&
  Object.getOwnPropertyDescriptor(error, "code")?.value === "ERR_SCRIPT_EXECUTION_TIMEOUT";

const compiles = (code) => {
  try {
    new vm.Script(code);
    return true;
  } catch {
    // intentionally ignored: that it does not compile is the answer
    return false;
  }
};
const SIGNS = /[<>"'`\\{}()=;$/]/;
/** Without a sign nothing is a program, and a smile in a message is none either. */
const couldRun = (text) => SIGNS.test(text) && (text.length > 9 || /[\p{L}\p{N}]/u.test(text));
/**
 * Whether a text of somebody else works as a part of this program. A quote in its place shows what it stands in: only the quote of a string
 * breaks the string, and every quote breaks what is no string.
 */
function isCode(code, text, ends) {
  if (!couldRun(text)) return false;
  for (let at = code.indexOf(text); at !== -1; at = code.indexOf(text, at + text.length)) {
    if (Date.now() > ends) throw tooLong();
    const put = (other) => code.slice(0, at) + other + code.slice(at + text.length);
    const around = ['"', "'", "`"].filter((quote) => !compiles(put(quote)));
    if (around.length > 1) return true;
    const [quote] = around;
    if (quote === undefined && /[/\n*]/.test(text)) return true;
    const plain = text.replace(/\\[\s\S]/g, "");
    if (quote !== undefined && (plain.includes(quote) || plain.endsWith("\\"))) return true;
    if (quote === "`" ? plain.includes("${") : quote !== undefined && plain.includes("\n"))
      return true;
  }
  return false;
}

const tooLong = () => refuse("ERR_PAGE_SCRIPT", "a page that takes too long");
/**
 * A page may load and send nothing, so nothing in it asks for that, also not on a day or after a use that this check does not come to. What
 * is no word of the program is left out before. A name that is put together from pieces is not found here, only when the page uses it.
 */
const NO_WORDS = /"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/.*/g;
const ASKS =
  /(?:(?<![.\w$]|function\s+)|\b(?:window|self|globalThis)\.)fetch\s*\((?![^()]*\)\s*\{)|\.sendBeacon\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|WebTransport|EventSource|RTCPeerConnection|SharedWorker|Worker)\b/;
/** They hide the rest of a line from whoever reads the code as a program of today, as this check does. A browser still knows them. */
const OLD_NOTES = /<!--|-->/;
/**
 * `vm` answers an `import(` with an error of this program, so none may start. The word cannot be written in another way, and much may stand
 * between it and its bracket. So what is said here is what may follow it: what no `import(` begins with.
 */
const IMPORTS =
  /\bimport\b(?!\s*(?:$|[\p{L}\p{N}_$"'`\\,:;)}\]!?=|&*{]|<[a-z/]|-\p{L}|\/[^/*]|\.\s*(?:["'`]|\p{Lu}|<\/)))/u;

class Page {
  constructor({ html, strangers }, ends) {
    this.ends = ends;
    // The page gets a world without one object of this program: the words above every object of ours lead to `process`.
    this.world = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    for (const one of PARTS) one.runInContext(this.world);
    this.port = this.world.parts;
    delete this.world.parts;
    this.ask("strangers", [strangers]);
    const { programs, said, looks } = this.ask("open", [html]);
    if (looks.some((one) => strangers.some((text) => SIGNS.test(text) && one.includes(text))))
      throw refuse("ERR_PAGE_UNSAFE", "a text of somebody else stands in a style");
    for (const [at, code] of programs.entries()) this.start(code, at + 1, strangers);
    for (const { at, name, code } of said) this.listen(at, name, code, strangers);
    this.ask("ready");
    this.settle();
    this.ask("seen");
  }

  /** Runs one script in the world of the page. */
  run(script) {
    if (Date.now() > this.ends) throw tooLong();
    try {
      // Without `displayErrors` nobody looks at what has been thrown before `hear` does.
      return script.runInContext(this.world, { timeout: STEP, displayErrors: false });
    } catch (error) {
      if (isTimeOver(error)) throw refuse("ERR_PAGE_SCRIPT", "a script that does not end");
      return this.hear(error);
    }
  }

  /** What the page has thrown is a refusal, unless only danger counts. */
  hear(error) {
    const said = this.ask("fallen", [], error);
    if (!this.isDisturbed) throw fallen(...said);
  }

  ask(name, given = [], act = null) {
    if (!Object.isExtensible(this.world))
      throw refuse("ERR_PAGE_SCRIPT", "a page that locks its own window");
    // The way to the parts is there for one call and under a name that nobody can know before, so the page never finds it.
    const key = `ask_${randomBytes(16).toString("hex")}`;
    this.port.act = act;
    Object.defineProperty(this.world, key, { value: this.port, configurable: true });
    const words = [key, name, JSON.stringify(given)].map((one) => JSON.stringify(one));
    const said = this.run(new vm.Script(`${key}.ask(${words.join(", ")})`));
    if (said === undefined) return null;
    const { answer, fault } = JSON.parse(said);
    if (fault !== null) throw refuse(fault.code, fault.text);
    return answer;
  }

  /** Refuses what may not even stand in a program. */
  look(code, where) {
    const lineOf = ({ index }) => code.slice(0, index).split("\n").length;
    const note = OLD_NOTES.exec(code);
    if (note !== null) {
      const place = `a ${note[0]} in line ${lineOf(note)} of ${where}`;
      throw refuse(
        "ERR_PAGE_BROKEN",
        `${place}: it can begin a comment, so write it in another way`,
      );
    }
    const words = code.replace(NO_WORDS, (one) => one.replace(/[^\n]/g, " "));
    const found = IMPORTS.exec(code) ?? ASKS.exec(words);
    if (found === null) return;
    const what = `${found[0].replace(/[^\w. ]/g, "").trim()} in line ${lineOf(found)} of ${where}`;
    throw refuse("ERR_PAGE_OUTSIDE", `${what}: the page may load and send nothing`);
  }

  start(code, number, strangers) {
    let script;
    try {
      script = new vm.Script(code, { filename: `page-${number}` });
    } catch (error) {
      const at = /\bpage-\d+:(\d+)/.exec(String(error.stack));
      throw fallen(error.name, at === null ? "" : ` in line ${at[1]} of script ${number}`);
    }
    if (strangers.some((text) => isCode(code, text, this.ends)))
      throw refuse("ERR_PAGE_UNSAFE", "a text of somebody else has become a part of the script");
    this.look(code, `script ${number}`);
    this.run(script);
    // What the script has asked for and this check does not have was kept, and the next question tells it.
    this.ask("controls");
  }

  listen(at, name, code, strangers) {
    const act = `(function (event) {${code}\n})`;
    if (!compiles(act)) throw refuse("ERR_PAGE_SCRIPT", "SyntaxError in an on… attribute");
    if (strangers.some((text) => SIGNS.test(text) && code.includes(text)))
      throw refuse("ERR_PAGE_UNSAFE", "a text of somebody else stands in an on… attribute");
    this.look(code, "an on… attribute");
    this.ask("listen", [at, name], this.run(new vm.Script(act)));
  }

  /** Lets two seconds pass, and says what the page shows then. */
  settle() {
    this.ask("wait");
    let turns = 0;
    while (this.ask("tick")) {
      turns += 1;
      if (turns > MANY.timers && this.isDisturbed) break;
      if (turns > MANY.timers)
        throw refuse("ERR_PAGE_SCRIPT", "a page that sets more timers than this check turns");
    }
    return this.ask("shown");
  }
}

/**
 * Uses the controls in rounds: some answer only after another one was used. In the second round the empty fields are filled in before each
 * use, because a button has a right to do nothing beside an empty field, and in the third one every field gets something else, because it
 * has a right to say the same about the same.
 */
function useAll(page) {
  const steps = [];
  const known = new Map();
  for (let round = 0; round < MANY.rounds; round += 1) {
    const waiting = page.ask("controls").filter((key) => !known.get(key));
    if (waiting.length === 0) break;
    for (const key of waiting) {
      if (round > 0) page.ask("fill", [round > 1]);
      const before = page.ask("shown");
      if (!page.ask("use", [key])) continue;
      if (steps.length === MANY.controls)
        throw refuse("ERR_PAGE_SCRIPT", `more than ${MANY.controls} uses of a control`);
      known.set(key, page.ask("shown") !== before || known.get(key) === true);
      steps.push({ key, round, after: page.settle() });
    }
  }
  return { steps, known };
}

/** A field may count only later, when a button is used. So the page is played once more without it, and it has to end differently. */
function counts(key, steps, page) {
  return steps.some((one) => {
    if (one.round > 0) page.ask("fill", [one.round > 1]);
    if (one.key !== key && !page.ask("use", [one.key])) return true;
    return page.settle() !== one.after;
  });
}

/**
 * Uses everything once more and more often, and tells everybody who listens to something that no hand does here: a mouse that moves, a page
 * that scrolls. In this state a page may break without a fault of its own, so only what it loads, sends or turns into a program counts.
 */
function disturb(page) {
  page.isDisturbed = true;
  page.ask("onlyDanger");
  for (let round = 0; round <= MANY.rounds; round += 1) {
    for (const key of page.ask("controls") ?? []) page.ask("use", [key]);
    page.ask("others");
    page.settle();
  }
}

let playing = null;
let lost = null;
process.on("unhandledRejection", (error) => {
  try {
    playing.hear(error);
  } catch (refusal) {
    lost ??= refusal;
  }
});

/** What a page has started and nobody has held is told by Node when the work is over. */
const turn = () => new Promise((done) => setImmediate(done));

/** How many controls a hand reaches and how many of them do something. Throws with the code of the first fault. */
export async function play(input) {
  // Nothing of the page before this one is told of this one.
  await turn();
  lost = null;
  const ends = Date.now() + WHOLE;
  const open = () => {
    playing = new Page(input, ends);
    return playing;
  };
  const { steps, known } = useAll(open());
  let dead = null;
  let reacting = 0;
  for (const [at, [key, isSeen]] of [...known].entries()) {
    if (isSeen || counts(key, steps, open())) reacting += 1;
    else dead ??= `${at + 1} of ${known.size} (${key.split(" ")[0]})`;
  }
  await turn();
  if (lost !== null) throw lost;
  disturb(open());
  await turn();
  if (lost !== null) throw lost;
  return { controls: known.size, reacting, dead };
}
