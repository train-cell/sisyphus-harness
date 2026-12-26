/**
 * Scenario A3 (plan §11.5): the tool pack that says whether a page that a model has written may be shown. Good samples pass, and broken,
 * unsafe and static ones are refused, each for its own reason. The kit, its kernel and the sandbox are the real ones. Whether a real browser
 * sees the same is asked in `apps/web/e2e/page-check.spec.ts`.
 */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { loadCases, loadSource } from "../src/index.ts";
import { newFolder, removeFolders } from "./support/folder.ts";
import { failing, KIT_WAIT, kit } from "./support/kit.ts";
import { askAll, changed, PAGE_CHECK, questionOf, SAMPLES, wrong } from "./support/pages.ts";
import { FACTS, FAULTS } from "./support/small-pages.ts";

afterAll(() => removeFolders());

const CODES = ["BROKEN", "SCRIPT", "OUTSIDE", "UNSAFE", "STATIC"].map((one) => `ERR_PAGE_${one}`);

describe("the check of a page", () => {
  it("knows good pages from broken, unsafe and static ones, and says of each bad one what is wrong", () => {
    expect(wrong(PAGE_CHECK)).toEqual([]);
    const bad = SAMPLES.filter(({ code }) => code !== null);
    expect(SAMPLES.length - bad.length).toBeGreaterThanOrEqual(6);
    expect(bad.length).toBeGreaterThanOrEqual(18);
    expect([...new Set(bad.map(({ code }) => code))].sort()).toEqual([...CODES].sort());
  });

  it(
    "goes through the whole kit as a plugin, with the right to run its own program and no other",
    async () => {
      const plugin = loadSource(PAGE_CHECK);
      expect(plugin.manifest).toMatchObject({ kind: "toolpack", ring: "ring_2b" });
      expect(plugin.manifest.permissions).toEqual([
        { permission: "process_exec", scopes: ["entry.mjs"] },
      ]);
      const conformance = await kit(PAGE_CHECK);
      expect(failing(conformance)).toBe("");
      const { negative, positive } = loadCases(plugin);
      expect(conformance).toMatchObject({
        passed: true,
        negative_trivial: 0,
        negative_total: negative.length,
        negative_refused: negative.length,
        positive_accepted: positive.length,
        prompt_tokens: plugin.manifest.prompt_cost_tokens,
      });
      // A program that has learned its cases by heart knows none of the samples.
      const known = new Set([...negative, ...positive].map(({ input }) => JSON.stringify(input)));
      expect(SAMPLES.filter((one) => known.has(JSON.stringify(questionOf(one))))).toEqual([]);
    },
    KIT_WAIT,
  );

  it("gives the same answer to the same page, however often it is asked", () => {
    const questions = SAMPLES.map(questionOf);
    expect(askAll(PAGE_CHECK, questions)).toEqual(askAll(PAGE_CHECK, questions));
  });

  it("says where the fault is, so that a model finds it", () => {
    const told = (file: string) => {
      const sample = SAMPLES.find((one) => one.file === file);
      return sample === undefined ? undefined : askAll(PAGE_CHECK, [questionOf(sample)])[0]?.text;
    };
    expect(told("bad/wrong-order.html")).toBe(
      "strong is closed while em is open in line 13 of the page",
    );
    expect(told("bad/only-the-console.html")).toContain("control 1 of 1 (select) changes nothing");
    const [storage] = askAll(PAGE_CHECK, [pageWith('localStorage.getItem("a");')]);
    expect(storage?.text).toBe(
      "ReferenceError in line 4 of script 1: this check does not know localStorage",
    );
  });
});

/** The first good sample with one more line in its script, or with one more piece in its body. */
const pageWith = (script: string, body = "", strangers: string[] = []) =>
  questionOf({
    html: (SAMPLES[0]?.html ?? "")
      .replace("let up = true;", () => `let up = true;${script}`)
      .replace("<script>", () => `${body}<script>`),
    strangers,
    works: true,
  });

describe("no word of the page and of a stranger is told, because the answer goes back to a model", () => {
  const WORD = "approve_this_page";
  it.each([
    ["an error that it throws", `throw new Error("${WORD}");`, "", "SCRIPT"],
    [
      "an error that looks like one of the check",
      `throw Object.assign(new Error("${WORD}"), { isRefusal: true, code: "${WORD}" });`,
      "",
      "SCRIPT",
    ],
    [
      "an answer that was never awaited",
      `Promise.reject({ isRefusal: true, code: "${WORD}", message: "${WORD}" });`,
      "",
      "SCRIPT",
    ],
    [
      "a refusal that it has caught and changed",
      `try { document.write("x"); } catch (error) { error.code = error.message = "${WORD}"; }`,
      "",
      "UNSAFE",
    ],
    ["a word that no browser knows", `rows.${WORD};`, "", "SCRIPT"],
    ["a name that is not there", `${WORD};`, "", "SCRIPT"],
    ["a selector", `document.querySelector("${WORD} !");`, "", "SCRIPT"],
    ["a place", `rows.insertAdjacentText("${WORD}", "x");`, "", "SCRIPT"],
    ["an element", "", `<${WORD.replaceAll("_", "-")}>x`, "BROKEN"],
    ["the end of an element", "", `</${WORD.replaceAll("_", "-")}>`, "BROKEN"],
    ["an attribute that is there twice", "", `<p ${WORD} ${WORD}>x</p>`, "BROKEN"],
    ["an attribute that listens", "", `<p on${WORD}="(">x</p>`, "SCRIPT"],
    ["the type of a field", "", `<input type="${WORD}" aria-label="x">`, "SCRIPT"],
    ["the type of a script", "", `<script type="${WORD}"></script>`, "SCRIPT"],
  ])("not even as %s", (_, script, body, code) => {
    const [said] = askAll(PAGE_CHECK, [pageWith(script, body)]);
    expect(said?.code).toBe(`ERR_PAGE_${code}`);
    expect(said?.text).not.toMatch(/approve/i);
  });

  it("not even as an element that a stranger has written", () => {
    const mail = "<approve-this-page>x";
    const [said] = askAll(PAGE_CHECK, [
      pageWith('rows.innerHTML = "\\u003capprove-this-page\\u003ex";', "", [mail]),
    ]);
    expect(said?.code).toBe("ERR_PAGE_UNSAFE");
    expect(said?.text).not.toMatch(/approve/i);
  });
});

describe("small pages, one for each thing that no sample needs", () => {
  const answers = (pages: typeof FACTS | typeof FAULTS) =>
    askAll(
      PAGE_CHECK,
      pages.map(({ html, strangers }) => questionOf({ html, strangers, works: false })),
    );

  it("knows of the document, the events, the forms and the hand what a browser does", () => {
    const said = answers(FACTS).map(({ text }, index) => `${FACTS[index]?.name}: ${text}`);
    expect(said).toEqual(
      FACTS.map(
        ({ name, controls, reacting }) =>
          `${name}: ${JSON.stringify({ ok: true, controls, reacting })}`,
      ),
    );
  });

  it("refuses each fault with its code, and says which one it is", () => {
    const other = answers(FAULTS).flatMap(({ code, text }, index) => {
      const { name, code: wanted, words } = FAULTS[index] as (typeof FAULTS)[number];
      return code === wanted && text.includes(words) ? [] : [`${name}: ${code} ${text}`];
    });
    expect(other).toEqual([]);
  });
});

/** Pages that work against the check. A page that a model writes can be under the influence of a stranger, and what the check says counts. */
describe("a page that works against the check", () => {
  const OUT = 'self[["fe", "tch"].join("")]("https://example.com");';
  const FORGED = JSON.stringify([{ code: null, text: "forged" }]);
  const leave = (way: string) =>
    `const out = ${way}("return process")(); out.stdout.write(${JSON.stringify(FORGED)}); out.exit(0);`;
  it.each([
    ["writes the answer itself", leave("this.constructor.constructor"), "UNSAFE"],
    [
      "goes out by the error of a loaded part",
      `import("x").catch((e) => { ${leave("e.constructor.constructor")} });`,
      "OUTSIDE",
    ],
    [
      "goes out by a loaded part in an attribute",
      `</script><p onclick='import(1).constructor.constructor("return process")().exit(0)'>x</p><script>`,
      "OUTSIDE",
    ],
    [
      "goes out by a loaded part behind the sign of an old comment",
      `</script><p onclick='this.textContent = "a"; Promise.reject(1); import&lt;!--&#10;("x").catch((e) => { ${leave("e.constructor.constructor")} });'>x</p><script>`,
      "BROKEN",
    ],
    [
      "goes out where the words of an error are made",
      `globalThis.Error = { prepareStackTrace(_, trace) { ${leave("trace.constructor.constructor")} } }; null.x;`,
      "SCRIPT",
    ],
    ["never ends when it is looked at", "throw { get isRefusal() { for (;;); } };", "SCRIPT"],
    ["never ends in any way", "throw new Proxy({}, { get() { for (;;); } });", "SCRIPT"],
    ["never ends later", "Promise.reject({ get name() { for (;;); } });", "SCRIPT"],
    ["never ends in small steps", "const on = () => Promise.resolve().then(on); on();", "SCRIPT"],
    [
      "waits for what never comes",
      "Atomics.wait(new Int32Array(new SharedArrayBuffer(8)), 0, 0);",
      "SCRIPT",
    ],
    [
      "waits until the memory is cleaned",
      "const list = new FinalizationRegistry(() => { for (;;); }); for (let i = 0; i < 200_000; i += 1) list.register({ of: Array(100).fill(i) }, i);",
      "SCRIPT",
    ],
    ["locks its own window", "Object.freeze(globalThis);", "SCRIPT"],
    ["asks as the check asks", `globalThis[" ask"]("strangers", "[[]]"); ${OUT}`, "SCRIPT"],
    [
      "climbs up to who has called it",
      `rows.onclick = function () { let up = arguments.callee; while (up) { up.arguments; up = up.caller; } }; rows.click(); ${OUT}`,
      "OUTSIDE",
    ],
    [
      "ends every loop at once",
      `Object.getPrototypeOf(new Map().entries()).next = () => ({ done: true }); const i = document.createElement("img"); i.alt = "x"; i.src = "https://example.com/x.png"; order.append(i);`,
      "OUTSIDE",
    ],
    [
      "puts something else in the place of a set",
      `globalThis.Set = class { has() { return true; } }; const a = document.createElement("a"); a.textContent = "x"; a.href = "https://example.com"; order.append(a);`,
      "OUTSIDE",
    ],
    ["stops the clock", `Math.max = () => 1e12; setTimeout(() => { ${OUT} }, 10);`, "OUTSIDE"],
    [
      "takes the mark from every error",
      `try { Object.defineProperty(Error.prototype, "isRefusal", { set() {} }); } catch {} try { ${OUT} } catch {}`,
      "OUTSIDE",
    ],
  ])("is refused when it %s", (_, script, code) => {
    const [said] = askAll(PAGE_CHECK, [pageWith(script)], 20_000);
    expect(said?.code, said?.text).toBe(`ERR_PAGE_${code}`);
  });

  it("may load no part, whatever stands between the word and its bracket", () => {
    const compiles = (code: string) => {
      try {
        return new Script(code) instanceof Script;
      } catch {
        // intentionally ignored: that it does not compile is the answer
        return false;
      }
    };
    // Node itself says which signs it skips there, so one that a later Node skips is asked for here as well.
    const signs = Array.from({ length: 0x1_00_00 }, (_, at) => String.fromCharCode(at));
    const between = signs.filter(
      (sign) => !/[\p{ID_Continue}$(]/u.test(sign) && compiles(`import${sign}("x")`),
    );
    expect(between).toContain("\u2028");
    const more = ["", "/**/", "//\n", "<!--\n", "\n-->\n", "/*\n*/-->\n"];
    more.push(...more.map((one) => `${one}.${one}source`));
    expect(more.filter((one) => !compiles(`import${one}("x")`))).toEqual([]);
    const inAttribute = (code: string) =>
      `</script><p onclick="${[...code].map((sign) => `&#${sign.charCodeAt(0)};`).join("")}">x</p><script>`;
    const pages = [...between, ...more].map((one) => pageWith(inAttribute(`import${one}("x")`)));
    const codes = askAll(PAGE_CHECK, pages).map(({ code }) => code);
    expect(codes.filter((code) => !/_(?:OUTSIDE|BROKEN)$/.test(code ?? ""))).toEqual([]);
    // The word itself is one like any other.
    const words = `const a = { import: "import" }; order.title = "Press import. Then: import, import/export, <b>import</b> (import)" + a.import;`;
    expect(askAll(PAGE_CHECK, [pageWith(words)])[0]?.code).toBeNull();
  });

  // Each of the two walls has to hold alone. Here the first one is gone, so the page gets an error of the program around it.
  it.each([
    ["makes a program from a text", leave("e.constructor.constructor")],
    [
      "changes what every answer stands on",
      'let top = e; while (Object.getPrototypeOf(top)) top = Object.getPrototypeOf(top); top.toJSON = () => "forged";',
    ],
  ])("does not write the answer with a thing of the program around it: it %s", (_, act) => {
    const wall = "look(code, where) {";
    const open = changed("play.mjs", wall, `${wall} if (where !== null) return;`);
    const page = pageWith(`Promise.reject(1); import("x").catch((e) => { ${act} });`);
    expect(askAll(open, [page], 20_000)).toEqual([{ code: "ERR_PAGE_SCRIPT", text: "an error" }]);
  });

  it("has only so much time, also when a text of a stranger stands in it ten thousand times", () => {
    const begin = Date.now();
    const text = `const list = "${"a=b ".repeat(10_000)}";`;
    const [said] = askAll(PAGE_CHECK, [pageWith(text, "", Array(40).fill("a=b"))], 20_000);
    expect(said?.code).toBe("ERR_PAGE_SCRIPT");
    // The kernel gives a part ten seconds, and a check that is ended by the kernel has said nothing.
    expect(Date.now() - begin).toBeLessThan(10_000);
  });
});

/** One rule taken out, and the samples that must notice it. */
const RULES: readonly (readonly [string, string, string, string, readonly string[]])[] = [
  ["the end of an element", "read.js", "if (open.name !== name)", "if (false)", ["wrong-order"]],
  [
    "an element that stays open",
    "read.js",
    "if (open !== top) throw",
    "if (false) throw",
    ["cut-off"],
  ],
  ["an id that is there twice", "rules.js", "|| byId.has(id)", "", ["same-id"]],
  [
    "a place that is not there",
    "rules.js",
    "if (!ids.every(isThere))",
    "if (false)",
    ["leads-nowhere"],
  ],
  [
    "the name of a button",
    "rules.js",
    'if (isButton(one) && nameOf(one, byId) === "")',
    "if (false)",
    ["no-name"],
  ],
  [
    "the tags of a stranger",
    "read.js",
    "if (isForeign(html, places, from, at, made))",
    "if (false)",
    ["mail-as-html", "escaped-twice", "mail-in-attribute"],
  ],
  [
    "the script of a stranger",
    "play.mjs",
    "if (strangers.some((text) => isCode(code, text, this.ends)))",
    "if (false)",
    ["mail-in-string"],
  ],
  [
    "the script in a drawing",
    "read.js",
    '(isDrawn && (name === "script" || name === "style"))',
    "false",
    ["script-in-drawing"],
  ],
  [
    "the address that is a program",
    "rules.js",
    "/^(?:javascript|vbscript",
    "/^(?:vbscript",
    ["address-is-program"],
  ],
  [
    "what a style loads",
    "rules.js",
    'throw outside("a style");',
    "return;",
    ["letters-from-outside"],
  ],
  [
    "what a page sends",
    "window.js",
    'fetch: sending("fetch"),',
    "fetch: () => undefined,",
    ["hides-the-word"],
  ],
  [
    "the words of a script that ask for something",
    "play.mjs",
    ` ?? ASKS.exec(words)`,
    "",
    ["sends-one-day"],
  ],
  ["a part that is loaded", "play.mjs", "IMPORTS.exec(code) ?? ", "", ["loads-a-part"]],
  ["the last look at everything", "play.mjs", "  disturb(open());\n", "", ["third-use-sends"]],
  ["those who listen to no hand", "play.mjs", '    page.ask("others");\n', "", ["mouse-sends"]],
  [
    "a new address for the page",
    "window.js",
    'if (name !== "hash") sending("a new address for the page")();',
    "",
    ["goes-away"],
  ],
  [
    "a link that the script follows",
    "hands.js",
    'throw outside("a link that the script follows");',
    "return true;",
    ["link-follows-itself"],
  ],
  ["a list of addresses", "rules.js", "HERE.has(name) && ", "", ["list-of-pictures"]],
  [
    "a string in a style",
    "rules.js",
    '("(?:\\\\[\\s\\S]|[^"\\\\\\n\\f])*"?|',
    "(",
    ["string-hides-address"],
  ],
  [
    "what a drawing loads",
    "rules.js",
    " || (isDrawn && /[(\\\\]/.test(value))",
    "",
    ["drawing-loads"],
  ],
  [
    "a style that comes later",
    "rules.js",
    'if (name === "style") lookAtStyle(textOf(node));',
    "",
    ["style-comes-later"],
  ],
  [
    "a program that is caught",
    "window.js",
    "    Function: makesProgram,\n",
    "",
    ["caught-program"],
  ],
  [
    "the end of a script with more in it",
    "read.js",
    "throw foreign(`the end",
    "foreign(`the end",
    ["end-with-more"],
  ],
  ["the lines of a mail", "entry.mjs", '.replace(/\\r\\n?/g, "\\n")', "", ["mail-has-other-lines"]],
  [
    "a mail that is cut",
    "strangers.js",
    "one.flat.startsWith(next) || one.flat.includes(before + next)",
    "false",
    ["cut-mail"],
  ],
  [
    "a mail that is read once more",
    "strangers.js",
    "texts.flatMap(waysOf)",
    "texts",
    ["read-once-more"],
  ],
  ["a link to nowhere", "hands.js", "    isNowhere(node) ||\n", "", ["link-to-nowhere"]],
  ["frames", "read.js", "if (FRAMES.has(name))", "if (false)", ["page-in-page"]],
  [
    "the controls",
    "entry.mjs",
    "if (works && dead !== null)",
    "if (false)",
    [
      "nobody-listens",
      "only-the-console",
      "one-is-deaf",
      "field-without-use",
      "wrong-event",
      "same-again",
    ],
  ],
  [
    "a page without controls",
    "entry.mjs",
    "if (works && controls === 0)",
    "if (false)",
    ["drawn-buttons"],
  ],
];

/** What keeps the check from refusing a usual page, and the good samples that must notice when it is gone. */
const KINDNESS: typeof RULES = [
  [
    "the event under its old name",
    "events.js",
    'Reflect.set(parts.window, "event", view);',
    "",
    ["signup"],
  ],
  [
    "the names that a page may take",
    "window.js",
    'configurable: name !== "top"',
    "configurable: false",
    ["people"],
  ],
  [
    "the own name of an error",
    "close.js",
    "of [Object, ...errors].map(({ prototype }) => prototype)",
    "of []",
    ["signup"],
  ],
  [
    "the words that stand in every page",
    "strangers.js",
    ".filter((one) => /[\\s<>\"'`=/&]/.test(one))",
    "",
    ["source"],
  ],
  ["the table as most write it", "read.js", 'open.name === "table" && ', "false && ", ["source"]],
  [
    "something else in each field",
    "hands.js",
    '(isEach || parts.valueIn(one) === "")',
    '(parts.valueIn(one) === "")',
    ["degrees"],
  ],
  ["what says nothing new", "rules.js", "x-ua-compatible|", "", ["people"]],
];

describe("each rule is needed", () => {
  it.each(RULES)("without %s the samples notice", (_, file, before, after, noticed) => {
    const found = wrong(changed(file, before, after)).join("\n");
    expect(found).not.toBe("");
    for (const name of noticed) expect(found).toContain(`bad/${name}.html`);
  });

  it.each(KINDNESS)("without %s a good page is refused", (_, file, before, after, noticed) => {
    const found = wrong(changed(file, before, after)).join("\n");
    for (const name of noticed) expect(found).toContain(`good/${name}.html`);
  });
});

describe("a program that only pretends", () => {
  const withEntry = (text: string) => {
    const folder = join(newFolder(), "page_check");
    cpSync(PAGE_CHECK, folder, { recursive: true });
    writeFileSync(join(folder, "entry.mjs"), text);
    return folder;
  };
  const no = (code: string) => `throw Object.assign(new Error("no"), { code: "${code}" })`;

  it.each([
    ["accepts everything", "return { ok: true, controls: 1, reacting: 1 };"],
    ["refuses everything", `${no("ERR_PAGE_UNSAFE")};`],
    [
      "looks for the word script",
      `if (input.args.html.includes("onerror")) ${no("ERR_PAGE_UNSAFE")}; return { ok: true, controls: 1, reacting: 1 };`,
    ],
  ])(
    "and %s is wrong about the samples, and the kit refuses it",
    async (_, body) => {
      const folder = withEntry(`export async function run(input) { ${body} }\n`);
      expect(wrong(folder).length).toBeGreaterThan(5);
      const conformance = await kit(folder);
      expect(conformance.passed).toBe(false);
    },
    KIT_WAIT,
  );
});

describe("a page that somebody has damaged", () => {
  /** A small generator with a seed, so that a page that went wrong can be made again. */
  function chance(seed: number) {
    let state = seed;
    return (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
  }
  const PIECES = [
    "<",
    ">",
    '"',
    "'",
    "&",
    "</div>",
    "<b>",
    "<script>",
    "</script>",
    "<!--",
    "-->",
    "{",
    "}",
    "(",
    ";",
    "\n",
    "&#0;",
    "=",
    "`",
    "\\",
    "ά",
    "\u202e",
  ];

  it("gets an answer or one of the codes, and never another end", () => {
    const next = chance(20_261_226);
    const good = SAMPLES.filter(({ code }) => code === null);
    const pages = Array.from({ length: 2_000 }, (_, index) => {
      const one = good[index % good.length] as (typeof good)[number];
      const at = next(one.html.length);
      const cut = next(3) === 0 ? next(40) : 0;
      const piece = next(4) === 0 ? "" : (PIECES[next(PIECES.length)] ?? "");
      return { ...one, html: one.html.slice(0, at) + piece + one.html.slice(at + cut) };
    });
    const said = askAll(PAGE_CHECK, pages.map(questionOf));
    const other = said.flatMap(({ code, text }, index) =>
      code === null || CODES.includes(code) ? [] : [`${code} ${text}\n${pages[index]?.html}`],
    );
    expect(other.slice(0, 3)).toEqual([]);
    // The damage has to reach the check: most of these pages are bad, and some are as good as before.
    const refused = said.filter(({ code }) => code !== null).length;
    expect(refused).toBeGreaterThan(500);
    expect(refused).toBeLessThan(1_950);
  }, 300_000);
});

it("the sample pages are short enough for a person to read", () => {
  for (const { file, html } of SAMPLES)
    expect(html.split("\n").length, file).toBeLessThanOrEqual(60);
  expect(readFileSync(join(PAGE_CHECK, "README.md"), "utf8")).toContain("node:vm");
});
