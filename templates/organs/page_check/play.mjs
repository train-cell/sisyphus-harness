// Plays one page: a small document of its own, the scripts of the page in it, and then a hand that uses every control. `node:vm` is no wall. It
// only keeps the names of the page apart from the ones of this program. The walls are those of the sandbox in which the kernel starts the
// whole plugin: no network, no other file, no other program.
import { readFileSync } from "node:fs";
import vm from "node:vm";

/** One step of the page takes at most this many milliseconds, everything together the other one. */
const STEP = 1_000;
const WHOLE = 8_000;
const MANY = { controls: 60, timers: 2_000, rounds: 3 };
const NAMES = ["read", "rules", "tree", "events", "looks", "element", "window", "hands"];
const PARTS = NAMES.map((name) => {
  const text = readFileSync(new URL(`./${name}.js`, import.meta.url), "utf8");
  return new vm.Script(text, { filename: `${name}.js` });
});
// What is refused is kept, because the page could catch it. The first one counts.
const FIRST = `globalThis.parts = {
  strangers: [],
  kept: [],
  keep(error) { this.kept[this.kept.length] = error; return error; },
  refuse: (code, text) => Object.assign(new Error(text), { code, isRefusal: true }),
}`;
// Then the page gets a world in which none of this can be seen or changed.
const LAST = `{
  const { parts } = globalThis;
  delete globalThis.parts;
  const { stringify, parse } = JSON;
  const ask = (name, given, act) => {
    let answer = null;
    try {
      if (name === "strangers") [parts.strangers] = parse(given);
      else answer = parts.acts[name](...parse(given), act);
    } catch (error) {
      if (!error?.isRefusal) throw error;
      if (!parts.kept.includes(error)) parts.keep(error);
    }
    const [fault] = parts.kept;
    return stringify({ answer: answer ?? null, fault: fault ? [fault.code, fault.message] : null });
  };
  Object.defineProperty(globalThis, " ask", { value: ask });
  const own = [Object, Array, String, Number, Boolean, Map, Set, WeakMap, Promise, RegExp, Reflect, JSON, Symbol];
  for (const one of own) for (const thing of [one, one.prototype]) if (thing) Object.freeze(thing);
}`;

export const refuse = (code, text) => Object.assign(new Error(text), { code, isRefusal: true });

/** What the page itself has thrown. Its words may be those of a stranger, so only the kind and the line are told. */
function told(error) {
  if (error?.isRefusal) return error;
  if (error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT")
    return refuse("ERR_PAGE_SCRIPT", "a script that does not end");
  const kind = ["TypeError", "ReferenceError", "SyntaxError", "RangeError", "EvalError"].find(
    (one) => one === error?.name,
  );
  if (kind === "EvalError") return refuse("ERR_PAGE_UNSAFE", "a text becomes a program");
  const line = /\bpage-(\d+):(\d+)/.exec(String(error?.stack ?? ""));
  const place = line === null ? "" : ` in line ${line[2]} of script ${line[1]}`;
  return refuse("ERR_PAGE_SCRIPT", `${kind ?? "an error"}${place}`);
}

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
/**
 * Whether a text of somebody else works as a part of this program. A quote in its place shows what it stands in: only the quote of a string
 * breaks the string, and every quote breaks what is no string.
 */
function isCode(code, text) {
  if (!SIGNS.test(text)) return false;
  for (let at = code.indexOf(text); at !== -1; at = code.indexOf(text, at + 1)) {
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

class Page {
  constructor({ html, strangers }, ends) {
    this.ends = ends;
    const place = {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    };
    this.world = vm.createContext({}, place);
    this.fault = null;
    for (const one of [new vm.Script(FIRST), ...PARTS, new vm.Script(LAST)])
      one.runInContext(this.world);
    this.ask("strangers", [strangers]);
    const { programs, said, looks } = this.ask("open", [html]);
    if (looks.some((one) => strangers.some((text) => SIGNS.test(text) && one.includes(text))))
      throw refuse("ERR_PAGE_UNSAFE", "a text of somebody else stands in a style");
    for (const [at, code] of programs.entries()) this.start(code, at + 1, strangers);
    for (const { at, name, code } of said) this.listen(at, name, code, strangers);
    this.ask("ready");
    this.settle();
  }

  run(script) {
    if (Date.now() > this.ends) throw refuse("ERR_PAGE_SCRIPT", "a page that takes too long");
    let answer;
    try {
      answer = script.runInContext(this.world, { timeout: STEP });
    } catch (error) {
      throw this.fault ?? told(error);
    }
    if (this.fault !== null) throw this.fault;
    return answer;
  }

  ask(name, given = [], act = "undefined") {
    const words = `globalThis[" ask"](${JSON.stringify(name)}, ${JSON.stringify(JSON.stringify(given))}, ${act})`;
    const { answer, fault } = JSON.parse(this.run(new vm.Script(words)));
    if (fault !== null) throw refuse(...fault);
    return answer;
  }

  start(code, number, strangers) {
    const loads = () => {
      this.fault = refuse("ERR_PAGE_OUTSIDE", "import(: the page may load and send nothing");
      throw this.fault;
    };
    let script;
    try {
      script = new vm.Script(code, { filename: `page-${number}`, importModuleDynamically: loads });
    } catch (error) {
      throw told(error);
    }
    if (strangers.some((text) => isCode(code, text)))
      throw refuse("ERR_PAGE_UNSAFE", "a text of somebody else has become a part of the script");
    this.run(script);
    // What the script has asked for and this check does not have was kept, and the next question tells it.
    this.ask("controls");
  }

  listen(at, name, code, strangers) {
    const act = `function (event) {${code}\n}`;
    if (!compiles(`(${act})`)) throw refuse("ERR_PAGE_SCRIPT", `SyntaxError in ${name}`);
    if (strangers.some((text) => SIGNS.test(text) && code.includes(text)))
      throw refuse("ERR_PAGE_UNSAFE", `a text of somebody else stands in ${name}`);
    this.ask("listen", [at, name], act);
  }

  /** Lets two seconds pass, and says what the page shows then. */
  settle() {
    this.ask("wait");
    let turns = 0;
    while (this.ask("tick")) {
      turns += 1;
      if (turns > MANY.timers)
        throw refuse("ERR_PAGE_SCRIPT", "a page that sets more timers than this check turns");
    }
    return this.ask("shown");
  }
}

/**
 * Uses the controls in rounds: some answer only after another one was used. From the second round on the empty fields are filled in before
 * each use, because a button has a right to do nothing beside an empty field.
 */
function useAll(page) {
  const steps = [];
  const known = new Map();
  for (let round = 0; round < MANY.rounds; round += 1) {
    const waiting = page.ask("controls").filter((key) => !known.get(key));
    if (waiting.length === 0) break;
    for (const key of waiting) {
      if (round > 0) page.ask("fill");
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
    if (one.round > 0) page.ask("fill");
    if (one.key !== key && !page.ask("use", [one.key])) return true;
    return page.settle() !== one.after;
  });
}

let lost = null;
process.on("unhandledRejection", (error) => {
  lost ??= told(error);
});

/** How many controls a hand reaches and how many of them do something. Throws with the code of the first fault. */
export async function play(input) {
  lost = null;
  const ends = Date.now() + WHOLE;
  const { steps, known } = useAll(new Page(input, ends));
  let dead = null;
  let reacting = 0;
  for (const [key, isSeen] of known) {
    if (isSeen || counts(key, steps, new Page(input, ends))) reacting += 1;
    else dead ??= key;
  }
  await new Promise((done) => setImmediate(done));
  if (lost !== null) throw lost;
  return { controls: known.size, reacting, dead };
}
