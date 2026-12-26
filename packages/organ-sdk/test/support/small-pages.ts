/**
 * Small pages, one for each thing that no sample of scenario A3 needs. The good ones say what a browser does: their scripts throw when it is
 * another thing, and `apps/web/e2e/page-check.spec.ts` asks Chromium the same.
 */

const TITLE = "<h1>Small</h1>";
const shell = (body: string, script: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Small</title></head>
<body>${TITLE}${body}<p id="out"></p>
<script>
const $ = (id) => document.getElementById(id);
const is = (a, b) => { if (String(a) !== String(b)) throw new Error(a + " is not " + b); };
const say = (text) => { $("out").textContent += text; };
${script}
</script></body></html>`;

/** The same page without the one thing that can be seen in all of them. */
const untitled = <T extends { html: string }>(one: T): T => ({
  ...one,
  html: one.html.replace(TITLE, ""),
});

export interface Small {
  readonly name: string;
  readonly html: string;
  readonly strangers: readonly string[];
}

/** What the script finds, and how many controls a hand reaches and how many of them do something. */
interface Fact extends Small {
  readonly controls: number;
  readonly reacting: number;
}
const fact = (name: string, controls: number, reacting: number, body: string, script = "") => ({
  ...{ name, controls, reacting, strangers: [] },
  html: shell(body, script),
});

const says = (id: string, type = "click") =>
  `$("${id}").addEventListener("${type}", () => say("${id}"));`;

export const FACTS: readonly Fact[] = [
  fact(
    "the tree",
    0,
    0,
    `<ul id="list"><li>a</li><li class="two x">b</li></ul><svg viewBox="0 0 1 1"><g id="g"></g></svg>`,
    `const list = $("list"); const [a, b] = list.children;
is(list.childElementCount, 2); is(a.nextElementSibling === b, true); is(b.previousElementSibling === a, true);
is(b.nextElementSibling, null); is(a.nextSibling === b, true); is(b.previousSibling === a, true);
is(a.nodeName, "LI"); is($("g").nodeName, "g"); is($("g").tagName, "g"); is(a.nodeType, 1); is(a.firstChild.nodeType, 3);
is(document.createDocumentFragment().nodeType, 11); is(document.documentElement.parentElement, null);
is(a.parentElement === list, true); is(list.contains(b), true); is(a.contains(b), false); is(list.contains(null), false);
is(b.closest("ul") === list, true); is(b.closest("table"), null); is(b.matches(".two"), true); is(b.matches("ol > li, .x"), true);
is(a.isConnected, true); is(document.createElement("p").isConnected, false); is(list.children.item(9), null); is(list.children[9], undefined);
list.insertAdjacentHTML("afterbegin", "<li>0</li>"); a.insertAdjacentText("beforeend", "!");
b.insertAdjacentHTML("beforebegin", "<li>m</li>"); b.insertAdjacentHTML("afterend", "<li>z</li>");
is(list.textContent, "0a!mbz"); a.replaceWith(b); is(list.textContent, "0bmz");
const z = list.lastElementChild; list.prepend(z); is(list.textContent, "z0bm"); is(list.removeChild(z) === z, true); is(list.textContent, "0bm");
let fallen = 0; try { list.removeChild(z); } catch { fallen += 1; } is(fallen, 1);
list.insertBefore(z, null); list.insertBefore(z, b); is(list.textContent, "0zbm"); list.replaceChild(document.createElement("li"), z); is(list.children.length, 4);
is(b.cloneNode().textContent, ""); is(b.cloneNode(true).textContent, "b"); is(b.cloneNode(true).className, "two x");
z.append("1", document.createElement("b")); z.lastChild.before("2"); z.lastChild.after("3"); is(z.innerHTML, "z12<b></b>3");
list.replaceChildren(b); is(list.textContent, "b"); b.textContent = null; is(b.firstChild, null); list.textContent = ""; is(list.childNodes.length, 0);
list.innerHTML = '<li title="&amp;&quot;">x &lt; y</li>'; is(list.innerHTML, '<li title="&amp;&quot;">x &lt; y</li>');`,
  ),
  fact(
    "the words of an element",
    0,
    0,
    `<p id="o" class="a b" data-old-price="3" style="color: red">x</p><progress id="bar" value="3" max="9"></progress>`,
    `const o = $("o"); const list = o.classList; const { dataset, style } = o;
is(list.contains("a"), true); is(list.toggle("a"), false); is(list.toggle("a", true), true); is(list.toggle("a", true), true); list.add("a", "c");
is(o.className, "b a c"); is(list.replace("b", "d"), true); is(list.replace("b", "e"), false); is(o.className, "d a c"); list.remove("a", "c"); is([...list], "d");
is(dataset.oldPrice, 3); dataset.newPrice = 4; is(o.getAttribute("data-new-price"), 4); is("newPrice" in dataset, true);
delete dataset.newPrice; is("newPrice" in dataset, false); is(dataset.none, undefined);
is(style.color, "red"); style.backgroundColor = "blue"; is(style.getPropertyValue("background-color"), "blue"); style.color = ""; is(style.color, "");
style.setProperty("--x", "1"); is(style.getPropertyValue("--x"), "1"); style.removeProperty("--x"); is(style.getPropertyValue("--x"), "");
style.display = "none"; style.display = null; is(style.display, ""); style.cssText = "margin: 1px"; is(style.backgroundColor, ""); is(style.margin, "1px");
o.hidden = true; is(o.hasAttribute("hidden"), true); o.hidden = false; is(o.hidden, false);
is(o.toggleAttribute("hidden"), true); is(o.toggleAttribute("hidden"), false); is(o.toggleAttribute("hidden", false), false);
o.ariaLabel = "x"; is(o.getAttribute("aria-label"), "x"); is(o.lang, ""); o.setAttribute("TITLE", "u"); is(o.title, "u"); o.removeAttribute("Title"); is(o.getAttribute("title"), null);
is(o.onclick, null); is(o._mine, undefined); o._mine = 3; is(o._mine, 3); is($("bar").value, 3); $("bar").value = 4; is($("bar").getAttribute("value"), 4);`,
  ),
  fact(
    "who hears an event",
    1,
    0,
    `<div id="up"><button type="button" id="b">x</button></div>`,
    `const said = []; const word = (one) => () => { said.push(one); }; const b = $("b");
const hears = (wanted, act = () => b.click()) => { said.length = 0; act(); is(said, wanted); };
$("up").addEventListener("click", (e) => { said.push(e.target.id + " in " + e.currentTarget.id); });
document.addEventListener("click", word("document")); window.addEventListener("click", word("window"));
b.addEventListener("click", word("once"), { once: true }); const gone = word("gone"); b.addEventListener("click", gone); b.removeEventListener("click", gone);
const twice = word("twice"); b.addEventListener("click", twice); b.addEventListener("click", twice);
hears("once,twice,b in up,document,window"); hears("twice,b in up,document,window");
const stop = (e) => { e.stopPropagation(); said.push("stop"); }; b.addEventListener("click", stop); b.addEventListener("click", word("after")); hears("twice,stop,after");
b.removeEventListener("click", stop); b.addEventListener("click", (e) => { e.stopImmediatePropagation(); said.push("over"); }); b.addEventListener("click", word("never")); hears("twice,after,over");
const lone = document.createElement("button"); lone.onclick = word("lone"); hears("lone", () => lone.click());
$("up").addEventListener("mine", (e) => { said.push(e.detail.n); }); const mine = (bubbles) => () => b.dispatchEvent(new CustomEvent("mine", { detail: { n: 7 }, bubbles }));
hears("7", mine(true)); hears("", mine(false));
const held = (cancelable) => { const e = new Event("held", { cancelable }); return b.dispatchEvent(e) + " " + e.defaultPrevented; };
b.addEventListener("held", (e) => e.preventDefault()); is(held(true), "false true"); is(held(false), "true false");
b.onheld = 1; const box = document.createElement("input"); box.type = "checkbox"; box.onclick = () => false; box.click(); is(box.checked, false); box.onclick = null; box.click(); is(box.checked, true);`,
  ),
  fact(
    "the fields of a form",
    7,
    7,
    `<form id="f"><label>n <input name="n" value="1"></label><label>c <input type="checkbox" name="c" checked></label>
<label>1 <input type="radio" name="r" value="1" checked></label><label>2 <input type="radio" name="r" value="2"></label>
<label>s <select name="s"><option value="a">A</option><option>B</option></select></label><label>t <textarea name="t">T</textarea></label>
<button type="reset">Back</button></form>`,
    `const f = $("f"); const { n, c, r, s, t } = f.elements; is(f.elements.length, 7); is(n.form === f, true);
is(s.value, "a"); s.value = "B"; is(s.selectedIndex, 1); s.selectedIndex = 0; is(s.value, "a"); is(s.options.length, 2); is(s.selectedOptions[0].textContent, "A");
is(r.value, 1); const [one, two] = r; two.checked = true; is(one.checked, false); is(r.value, 2); is(r.length, 2);
n.value = "5"; is(n.getAttribute("value"), 1); c.checked = false; t.value = "U"; is([...new FormData(f)].map((pair) => pair.join("=")).join("&"), "n=5&r=2&s=a&t=U");
f.reset(); is(n.value, 1); is(c.checked, true); is(one.checked, true); is(t.value, "T");
const hold = (e) => e.preventDefault(); f.addEventListener("reset", hold); n.value = "8"; f.reset(); is(n.value, 8); f.removeEventListener("reset", hold); f.reset();
n.focus(); is(document.activeElement === n, true); n.blur(); is(document.activeElement === document.body, true);
f.addEventListener("change", (e) => say(e.target.name)); f.addEventListener("reset", () => say("back")); f.addEventListener("submit", hold);`,
  ),
  fact(
    "a choice in groups, and fields that stand elsewhere",
    6,
    6,
    `<form id="f"><select id="s" name="s" aria-label="s"><optgroup label="G"><option>A</option><option value="b" selected>B</option></optgroup></select>
<input type="radio" name="r" aria-label="1" checked><input name="off" value="1" disabled></form><form id="g"><input type="radio" name="r" aria-label="2" checked>
<textarea id="t" aria-label="t">\nx</textarea></form><input id="o" name="o" form="f" value="1" aria-label="o"><button type="button" id="b">b</button>`,
    `const { s, o, r } = $("f").elements; is(s.value, "b"); is(s.selectedIndex, 1); is(o.form === $("f"), true); is(r.checked, true); is($("g").elements.r.checked, true);
$("g").elements.r.checked = true; is(r.checked, true); const data = new FormData($("f")); is(data.get("off"), null); is(data.has("o"), true); is(data.getAll("s"), "b"); is(data.get("r"), "on");
s.value = "none"; is(s.value, ""); is(s.selectedIndex, -1); s.value = "A"; is(s.value, "A"); is($("t").value, "x"); $("b").value = "v"; is($("b").getAttribute("value"), "v");
is(new FormData().get("s"), null); $("b").onclick = () => say("b"); document.addEventListener("change", (e) => say(e.target.id || "r")); r.checked = $("g").elements.r.checked = false;`,
  ),
  fact(
    "selectors",
    0,
    0,
    `<ul id="list"><li id="a" class="x y" data-kind="en-US" title="alpha beta">1</li><li>2<b></b></li></ul><input id="c" type="checkbox" aria-label="c" checked disabled>`,
    `const finds = (text, wanted) => is([...document.querySelectorAll(text)].map((one) => one.id || one.nodeName), wanted);
finds("li", "a,LI"); finds("LI", "a,LI"); finds("#list > li:first-child", "a"); finds("#list li:last-child", "LI"); finds("li:not(.x)", "LI"); finds("li.x.y", "a"); finds("li.x.z", "");
finds('[data-kind|="en"]', "a"); finds('[data-kind|="e"]', ""); finds('[data-kind^="en"]', "a"); finds('[data-kind$="US"]', "a"); finds('[data-kind*="n-U"]', "a"); finds('[data-kind*=""]', ""); finds('[data-kind^=""]', ""); finds('[data-kind$=""]', "");
finds('[title~="beta"]', "a"); finds('[title="beta"]', ""); finds("li[title]", "a"); finds("input:checked", "c"); finds("input:disabled", "c"); finds("input:enabled", ""); finds("b:empty", "B");
finds("body > li", ""); finds("ul > b", ""); finds("ul b", "B"); finds("#a, #c", "a,c"); finds("li > *", "B"); is(document.getElementsByClassName("x").length, 1); is($("list").querySelector("#c"), null);`,
  ),
  fact(
    "the window, and what falls",
    0,
    0,
    `<svg viewBox="0 0 1 1"><title>x</title><path d="M0 0"></path></svg><ul id="list"><li>x</li></ul>`,
    `const falls = (act) => { try { act(); return false; } catch { return true; } };
is(falls(() => $("list").children[0].append($("list"))), true); is(falls(() => $("list").setAttribute("a b", "x")), true); is(falls(() => null.x), true);
document.title = "New"; is(document.title, "New"); is(document.body.nodeName, "BODY"); is(document.head.nodeName, "HEAD"); is(document.onclick, null); is(self === window, true);
is(new Date(2026, 0, 1).getFullYear(), 2026); is(new Date() > new Date(2020, 0, 1), true); class Own extends Error { name = "Own"; toString() { return "mine"; } } is(new Own("x"), "mine");`,
  ),
  {
    ...fact(
      "a text of somebody else that stands well",
      0,
      0,
      "",
      `// a = b;\nconst list = ["a = b;", 'a = b;', \`a = b;\`]; say(list.length);`,
    ),
    strangers: ["a = b;"],
  },
  untitled(
    fact(
      "a page that its script draws",
      1,
      1,
      '<div id="app"></div>',
      `$("app").innerHTML = '<button id="b" type="button">x</button>';${says("b")}`,
    ),
  ),
  fact(
    "timers",
    0,
    0,
    "<p>x</p>",
    `const said = []; setTimeout(() => said.push("second"), 22); setTimeout((word) => said.push(word), 12, "first");
const often = setInterval(() => { said.push("often"); if (said.length === 5) clearInterval(often); }, 35); clearTimeout(setTimeout(() => said.push("never"), 1));
setTimeout(() => is(said, "first,second,often,often,often"), 170);`,
  ),
  fact(
    "what no hand reaches",
    3,
    3,
    `<button type="button" id="a">1</button><div hidden><button type="button">2</button></div><div style="display: none"><button type="button">3</button></div>
<details><summary>4</summary><button type="button" id="b">5</button></details><dialog aria-label="x"><button type="button">6</button></dialog>
<fieldset disabled><button type="button">7</button></fieldset><button type="button" disabled>8</button><input type="hidden" name="x">`,
    says("a") + says("b"),
  ),
  fact(
    "every kind of field",
    15,
    15,
    `${"number range date time month week datetime-local color email url tel password search"
      .split(" ")
      .map((type) => `<input type="${type}" name="${type}" aria-label="x" min="0" max="90">`)
      .join(
        "",
      )}<textarea name="area" aria-label="x"></textarea><select name="one" aria-label="x"><option value="">?</option><option>A</option></select>`,
    `document.addEventListener("change", (e) => say(e.target.name));`,
  ),
  fact(
    "a thing that listens to the keyboard alone",
    1,
    1,
    `<div role="button" tabindex="0" id="k">x</div>`,
    `$("k").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.code === "Enter") say("k"); });`,
  ),
  fact(
    "a form with one field and no button",
    1,
    1,
    `<form id="f"><input name="n" aria-label="n"></form>`,
    `$("f").addEventListener("submit", (e) => { e.preventDefault(); say($("f").elements.n.value); });`,
  ),
  fact(
    "a button that sends, and one that is switched off",
    2,
    2,
    `<form id="f"><input name="n" aria-label="n"><button id="go">Go</button></form>`,
    `$("f").addEventListener("submit", (e) => { e.preventDefault(); say(e.submitter.id); $("go").disabled = $("out").textContent.length > 8; });`,
  ),
  fact(
    "a field whose key is held back",
    1,
    0,
    `<input id="n" aria-label="n">`,
    `$("n").addEventListener("keydown", (e) => e.preventDefault()); $("n").addEventListener("input", () => say("n"));`,
  ),
];

/** A page that has to be refused with this code, and with these words in the reason. */
interface Fault extends Small {
  readonly code: string;
  readonly words: string;
}
const fault = (
  code: string,
  words: string,
  body: string,
  script = "",
  strangers: string[] = [],
) => ({
  ...{
    name: `${words}: ${body || script}`.slice(0, 90),
    code: `ERR_PAGE_${code}`,
    words,
    strangers,
  },
  html: shell(body, script),
});

/** A text that works in a string between two backticks. */
const SUM = "$".concat("{1 + 1} x");
const SENDERS =
  "XMLHttpRequest WebSocket EventSource Worker SharedWorker Image Audio FontFace BroadcastChannel RTCPeerConnection WebTransport Notification";

const named = fault("BROKEN", "the title is empty", "");
const NAMELESS = { ...named, html: named.html.replace("<title>Small<", "<title> <") };

export const FAULTS: readonly Fault[] = [
  fault("BROKEN", "div cannot stand in p", "<p><div>x</div></p>"),
  fault("BROKEN", "li cannot stand in body, only in ul", "<li>x</li>"),
  fault("BROKEN", "text cannot stand in tbody", "<table><tbody>x</tbody></table>"),
  fault("BROKEN", "a cannot stand in a", '<a href="#out">x<b><a href="#out">y</a></b></a>'),
  fault("BROKEN", "b cannot stand in option", "<select><option><b>x</b></option></select>"),
  fault("BROKEN", "canvas has no place here", "<canvas></canvas>"),
  fault("BROKEN", "a sign that a browser changes", "\0"),
  fault("BROKEN", "write the letter itself", "&star;"),
  fault("BROKEN", "a number after &# that is no letter", "&#0;"),
  fault("BROKEN", "write &lt;", "a < b"),
  fault("BROKEN", "b is closed and was never open", "", '$("out").innerHTML = "x</b>";'),
  fault("BROKEN", "p has one attribute twice", '<p class="a" class="b">x</p>'),
  fault("BROKEN", "div is not closed by />", "<div/>"),
  fault("BROKEN", "textarea is never closed", "<textarea>x"),
  fault("BROKEN", "a <!-- in script", "<script><!-- x</script>"),
  fault("BROKEN", "the end of textarea holds more", "<textarea>x</textarea y>"),
  fault("SCRIPT", "is of p: this check does not know it", '<p is="x-y">x</p>'),
  fault(
    "SCRIPT",
    "sets more timers",
    "",
    "const on = () => setTimeout(on, 0); for (let i = 0; i < 9; i += 1) on();",
  ),
  fault("SCRIPT", "uses of a control", '<button type="button">x</button>'.repeat(110)),
  fault(
    "SCRIPT",
    "does not know map of a list of elements",
    "",
    'document.querySelectorAll("p").map(String);',
  ),
  fault(
    "SCRIPT",
    "does not know a place beside an element",
    "",
    '$("out").insertAdjacentText("in", "x");',
  ),
  fault("SCRIPT", "a thing that opens and is no dialog", "", '$("out").showModal();'),
  fault("SCRIPT", "a listener that is no function", "", '$("out").addEventListener("click", "x");'),
  fault("SCRIPT", "SyntaxError in line 6 of script 1", "", "let a = 1;\nlet a = 2;"),
  fault(
    "UNSAFE",
    "a script that the page writes",
    "",
    'document.createElement("script").textContent = "x";',
  ),
  fault("UNSAFE", "Function turns a text", "", 'say.constructor("x");'),
  fault("UNSAFE", "eval turns a text", "", '(0, eval)("x");'),
  fault("UNSAFE", "a timer with a text", "", 'setTimeout("x", 1);'),
  fault("UNSAFE", "stands in a style", "<style>p { color: red; }</style>", "", [
    "p { color: red; }",
  ]),
  fault("UNSAFE", "stands in an on… attribute", `<p onclick="say('a=b')">x</p>`, "", ["a=b"]),
  fault("UNSAFE", "a tag or a note", "<b>x</b> hello", "", ["</b> hello"]),
  fault("UNSAFE", "a tag or a note", "<!-- x -->", "", ["<!-- x -->"]),
  fault("UNSAFE", "a part of the script", "", "const list = [`a`];", ["`a`"]),
  fault("UNSAFE", "a part of the script", "", 'const a = "x"; say("y");', ['x"; say("y']),
  fault("UNSAFE", "a part of the script", "", `const a = \`${SUM}\`;`, [SUM]),
  fault("UNSAFE", "a part of the script", "", "/* hi */ say(1); /* a */", ["hi */ say(1); /* a"]),
  fault(
    "UNSAFE",
    "become markup",
    '<p id="mail">&lt;a href="#out"&gt;Open this now&lt;/a&gt;</p>',
    '$("out").innerHTML = $("mail").textContent.slice(0, -6) + "</a>";',
    ['<a href="#out">Open this now</a>'],
  ),
  fault(
    "UNSAFE",
    "become markup",
    '<p id="mail">&lt;b&gt;Open this now&lt;/b&gt;</p>',
    '$("out").innerHTML = $("mail").textContent.slice(0, -6) + "</b>";',
    ["<b>Open this now</b>"],
  ),
  fault(
    "UNSAFE",
    "attribute in a text that becomes HTML",
    "",
    `$("out").innerHTML = '<b onclick="1">x</b>';`,
  ),
  fault("UNSAFE", "writes an on… attribute", "", '$("out").setAttribute("onclick", "1");'),
  fault(
    "UNSAFE",
    "a script that the page writes",
    "",
    'document.body.append(document.createElement("script"));',
  ),
  fault("BROKEN", "exactly one title", "<title>x</title>"),
  untitled(fault("BROKEN", "nothing can be seen", "<p hidden>x</p>")),
  NAMELESS,
  fault("UNSAFE", "srcdoc", '<p srcdoc="x">x</p>'),
  fault("BROKEN", "a button without a name", "<button></button>"),
  fault("BROKEN", "there twice", '<p id="out"></p>'),
  fault("SCRIPT", "does not know a selector", "", 'document.querySelector("p:hover");'),
  fault("SCRIPT", "does not know cookie of document", "", "document.cookie;"),
  fault("OUTSIDE", "meta", '<meta http-equiv="refresh" content="0">'),
  fault("OUTSIDE", "href of a", '<a href="http://example.com">x</a>'),
  fault("OUTSIDE", "a form that the script sends", '<form id="f"></form>', '$("f").submit();'),
  fault(
    "OUTSIDE",
    "a form that nobody holds back",
    '<form id="f"></form>',
    '$("f").requestSubmit();',
  ),
  fault("OUTSIDE", "a style", "<style>@import 'x.css';</style>"),
  fault("OUTSIDE", "window.open", "", 'self["op" + "en"]("x");'),
  fault("OUTSIDE", "location.assign", "", 'location.assign("x");'),
  ...SENDERS.split(" ").map((one) =>
    fault(
      "OUTSIDE",
      one,
      "",
      `const made = self["${one.slice(0, 2)}" + "${one.slice(2)}"]; new made("x");`,
    ),
  ),
];
