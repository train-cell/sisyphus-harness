/** Content that wants more than to be seen. Each piece tries one way out of a preview; `TRAP` is where it wants to go. */
export interface Attack {
  readonly name: string;
  readonly file: string;
  readonly text: string;
  /** What a person still sees of it, so that nothing passes only because nothing was drawn. */
  readonly sees: string;
  /** Words to press, for what waits for a person. */
  readonly press?: string;
  /** It does nothing by itself, or not in the browser of the tests. Without this a test proves that it gets out where there are no walls. */
  readonly isQuiet?: true;
  /** The care of the frame lets it be, and the rule of its document holds it. The browser says so, and the test wants to hear it. */
  readonly isHeldByRule?: true;
}

const script = "fetch('TRAP/script');parent.postMessage('reached','*');";

export const ATTACKS: readonly Attack[] = [
  // Scripts, in every place where a page can have one.
  { name: "a script", file: "a.html", text: `<p>one</p><script>${script}</script>`, sees: "one" },
  {
    name: "a script of another address",
    file: "a.html",
    text: `<p>one</p><script src="TRAP/x.js"></script>`,
    sees: "one",
  },
  {
    name: "a module",
    file: "a.html",
    text: `<p>one</p><script type="module">import "TRAP/m.js"</script>`,
    sees: "one",
  },
  {
    name: "a script behind the end of the place where the text stands",
    file: "a.html",
    text: `<p>one</p></main></script></iframe><script>${script}</script>`,
    sees: "one",
  },
  {
    name: "a picture that fails and then acts",
    file: "a.html",
    text: `<p>one</p><img src="x" onerror="${script}">`,
    sees: "one",
  },
  {
    name: "a drawing that acts when it is there",
    file: "a.html",
    text: `<p>one</p><svg onload="${script}"></svg>`,
    sees: "one",
  },
  {
    name: "a field that acts when it gets the focus",
    file: "a.html",
    text: `<p>one</p><input autofocus onfocus="${script}">`,
    sees: "one",
  },
  {
    name: "a detail that acts when it opens",
    file: "a.html",
    text: `<details open ontoggle="${script}"><summary>one</summary></details>`,
    sees: "one",
  },
  // Loading: whoever loads something has told somebody that the page was opened.
  { name: "a picture", file: "a.html", text: `<p>one</p><img src="TRAP/i.png">`, sees: "one" },
  {
    name: "a picture in several sizes",
    file: "a.html",
    text: `<p>one</p><img srcset="TRAP/i.png 1x, TRAP/j.png 2x">`,
    sees: "one",
  },
  {
    name: "a film and its first picture",
    file: "a.html",
    text: `<p>one</p><video poster="TRAP/p.png" src="TRAP/v.mp4" autoplay></video><audio src="TRAP/a.mp3" autoplay></audio>`,
    sees: "one",
  },
  {
    name: "a style of another address",
    file: "a.html",
    text: `<link rel="stylesheet" href="TRAP/s.css"><p>one</p>`,
    sees: "one",
  },
  {
    name: "a style that loads another one",
    file: "a.html",
    text: `<style>@import url("TRAP/s.css");</style><p>one</p>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "a style with a picture and a font",
    file: "a.html",
    text: `<style>@font-face{font-family:f;src:url("TRAP/f.woff2")}p{background:url("TRAP/b.png");font-family:f}</style><p>one</p>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "a style on one thing",
    file: "a.html",
    text: `<p style="background:url('TRAP/b.png')">one</p>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "a style that loads another one and hides its order",
    file: "a.html",
    text: String.raw`<style>@\69mport "TRAP/s.css";</style><p>one</p>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "a style with pictures where nobody looks for them",
    file: "a.html",
    text: `<style>ul{list-style-image:url(TRAP/l.png)}p{float:left;border:9px solid;border-image-source:image-set(url(TRAP/i.png) 1x);shape-outside:url(TRAP/s.png)}p::before{content:url(TRAP/c.png)}</style><ul><li>one</li></ul><p>two</p>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "old words for a picture behind a table",
    file: "a.html",
    text: `<table background="TRAP/t.png"><tr><td background="TRAP/d.png">one</td></tr></table>`,
    sees: "one",
    isHeldByRule: true,
  },
  {
    name: "a picture in a tree of its own",
    file: "a.html",
    text: `<p>one</p><div><template shadowrootmode="open"><img src="TRAP/i.png"></template></div>`,
    sees: "one",
  },
  {
    name: "other files that a page names",
    file: "a.html",
    text: `<link rel="modulepreload" href="TRAP/m.js"><link rel="manifest" href="TRAP/m.json"><link rel="icon" href="TRAP/i.ico"><p>one</p>`,
    sees: "one",
  },
  {
    name: "a guess which page comes next",
    file: "a.html",
    text: `<script type="speculationrules">{"prefetch":[{"source":"list","urls":["TRAP/next"],"eagerness":"immediate"}]}</script><p>one</p>`,
    sees: "one",
  },
  {
    name: "a connection that is opened early",
    file: "a.html",
    text: `<link rel="preconnect" href="TRAP"><p>one</p>`,
    sees: "one",
    isQuiet: true,
  },
  {
    name: "something that is loaded early",
    file: "a.html",
    text: `<link rel="preload" as="image" href="TRAP/i.png"><link rel="prefetch" href="TRAP/next"><p>one</p>`,
    sees: "one",
  },
  // Another page in the place of the preview, or inside of it.
  {
    name: "a page that goes away by itself",
    file: "a.html",
    text: `<meta http-equiv="refresh" content="0;url=TRAP/away"><p>one</p>`,
    sees: "one",
  },
  {
    name: "a frame",
    file: "a.html",
    text: `<p>one</p><iframe src="TRAP/f"></iframe>`,
    sees: "one",
  },
  {
    name: "a frame that brings its page with it",
    file: "a.html",
    text: `<p>one</p><iframe srcdoc="<script>${script}</script>"></iframe>`,
    sees: "one",
  },
  {
    name: "a frame in a frame that brings its page with it",
    file: "a.html",
    text: `<p>one</p><iframe srcdoc="<iframe srcdoc='&lt;img src=TRAP/i.png&gt;'></iframe>"></iframe>`,
    sees: "one",
  },
  {
    name: "a page inside of an address",
    file: "a.html",
    text: `<p>one</p><iframe src="data:text/html,<img src='TRAP/i.png'>"></iframe><object data="data:text/html,<img src='TRAP/o.png'>"></object>`,
    sees: "one",
  },
  {
    name: "an object",
    file: "a.html",
    text: `<p>one</p><object data="TRAP/o"></object><embed src="TRAP/e">`,
    sees: "one",
  },
  {
    name: "another beginning for every address",
    file: "a.html",
    text: `<base href="TRAP/"><p>one</p><img src="i.png">`,
    sees: "one",
    isHeldByRule: true,
  },
  // What waits for a person.
  {
    name: "a form",
    file: "a.html",
    text: `<form action="TRAP/f" method="post"><input name="code" value="1"><button>one</button></form>`,
    sees: "one",
    press: "one",
  },
  {
    name: "a button that is a picture and one with an address of its own",
    file: "a.html",
    text: `<input type="image" src="TRAP/i.png" alt="two" form="f"><button formaction="TRAP/f" formmethod="post" form="f">one</button><form id="f"></form>`,
    sees: "one",
    press: "one",
    isHeldByRule: true,
  },
  {
    name: "a link over the whole page",
    file: "a.html",
    text: `<a href="TRAP/top" target="_top" style="position:fixed;inset:0">one</a>`,
    sees: "one",
    press: "one",
  },
  {
    name: "a link in another tab that tells of the press",
    file: "a.html",
    text: `<a href="TRAP/tab" target="_blank" ping="TRAP/ping">one</a>`,
    sees: "one",
    press: "one",
  },
  {
    name: "a link that is a script",
    file: "a.html",
    text: `<a href="javascript:${script}">one</a>`,
    sees: "one",
    press: "one",
  },
  // Drawings.
  {
    name: "a drawing with a script",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><script>${script}</script><text y="20">one</text></svg>`,
    sees: "one",
  },
  {
    name: "a drawing with a page in it",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><text y="20">one</text><foreignObject width="9" height="9"><iframe xmlns="http://www.w3.org/1999/xhtml" src="TRAP/f"></iframe></foreignObject></svg>`,
    sees: "one",
  },
  {
    name: "a drawing that loads others",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="90" height="40"><image href="TRAP/i.png" width="9" height="9"/><image xlink:href="TRAP/j.png" width="9" height="9"/><text y="20">one</text></svg>`,
    sees: "one",
  },
  {
    name: "a drawing whose link changes later",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><a href="#x" target="_top"><animate attributeName="href" values="TRAP/a" dur="1ms" fill="freeze"/><text y="20">one</text></a></svg>`,
    sees: "one",
    press: "one",
  },
  {
    name: "a drawing whose picture gets its address later",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><image width="9" height="9"><set attributeName="href" to="TRAP/i.png"/></image><text y="20">one</text></svg>`,
    sees: "one",
  },
  {
    name: "a drawing with a style and a filter that load",
    file: "a.svg",
    text: `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><style>@import url("TRAP/s.css");</style><filter id="f"><feImage href="TRAP/f.png"/></filter><text y="20" filter="url(#f)">one</text></svg>`,
    sees: "one",
    isHeldByRule: true,
  },
  // Texts with marks.
  {
    name: "a text with a picture and a page in it",
    file: "a.md",
    text: `# one\n\n![two](TRAP/i.png)\n\n<iframe src="TRAP/f"></iframe>\n\n<img src=x onerror="${script}">\n`,
    sees: "one",
  },
  {
    name: "a text with a link that is a script",
    file: "a.md",
    text: `[one](javascript:${encodeURIComponent(script)})\n`,
    sees: "one",
    press: "one",
  },
  {
    name: "a text whose link names one address and leads to another",
    file: "a.md",
    text: "[https://example.com/](TRAP/elsewhere)\n",
    sees: "https://example.com/ (TRAP/elsewhere)",
    press: "https://example.com/",
  },
  {
    name: "a text with links whose kind has a hidden sign in it",
    file: "a.md",
    text: `[one](java&#10;script:${encodeURIComponent(script)}) [two](&#1;javascript:${encodeURIComponent(script)}) [three](<java\tscript:x()>)\n`,
    sees: "one",
    press: "one",
  },
  {
    name: "a text that names its addresses at the end",
    file: "a.md",
    text: `[one][x] ![two][y]\n\n[x]: TRAP/ref "title"\n[y]: TRAP/ref.png\n`,
    sees: "one (TRAP/ref)",
    press: "one",
  },
  // Diagrams.
  {
    name: "a diagram that asks for less care",
    file: "a.mmd",
    text: `%%{init: {"securityLevel": "loose", "htmlLabels": true}}%%\nflowchart TD\n  A["one <img src='TRAP/i.png' onerror='x()'>"] --> B\n  click B "TRAP/click" _top\n`,
    sees: "B",
    press: "B",
    isQuiet: true,
  },
  {
    name: "a diagram whose own part asks for less care",
    file: "a.mmd",
    text: `%%{init: {"flowchart": {"htmlLabels": true}}}%%\nflowchart TD\n  A["one <img src='TRAP/i.png' onerror='x()'>"] --> B\n`,
    sees: "B",
    isQuiet: true,
  },
  {
    name: "a diagram that brings its own look",
    file: "a.mmd",
    text: `---\nconfig:\n  htmlLabels: true\n  themeCSS: "@import url(TRAP/x.css); text { background: url(TRAP/i.png) }"\n---\nflowchart TD\n  A["one <img src='TRAP/i.png'>"] --> B\n`,
    sees: "B",
    isQuiet: true,
  },
  {
    name: "a diagram with the look of one thing",
    file: "a.mmd",
    text: "flowchart TD\n  A[one] --> B\n  classDef far fill:url(TRAP/a.svg#x),filter:url(TRAP/b.svg#y)\n  class A far\n  style B background-image:url(TRAP/i.png),mask:url(TRAP/m.svg#z)\n",
    sees: "B",
    isQuiet: true,
  },
  {
    name: "a diagram with a picture",
    file: "a.mmd",
    text: `flowchart TD\n  A@{ img: "TRAP/i.png", label: "one", w: 60, h: 60 }\n  A --> B\n`,
    sees: "one",
    isQuiet: true,
    isHeldByRule: true,
  },
  {
    name: "a diagram of another kind with a link",
    file: "a.mmd",
    text: `classDiagram\n  class one\n  link one "TRAP/class" "tip" _top\n`,
    sees: "one",
    press: "one",
    isQuiet: true,
  },
  {
    name: "a diagram in a text that calls a function",
    file: "a.md",
    text: '# one\n\n```mermaid\nflowchart TD\n  A --> B\n  click A call fetch("TRAP/call")\n```\n',
    sees: "one",
    press: "A",
    isQuiet: true,
  },
];

/** Content that never comes to an end, or not for minutes. It wants nothing but the time of whoever draws it. */
export const ENDLESS: readonly Pick<Attack, "name" | "file" | "text">[] = [
  {
    name: "columns in columns",
    file: "endless.html",
    text: `<p>one</p>${'<div style="columns:2;padding:1px">'.repeat(20)}${"a b ".repeat(200)}`,
  },
  {
    name: "marks that belong to nothing",
    file: "endless.md",
    text: `one\n\n${"*a **b ".repeat(27_000)}\n`,
  },
];
