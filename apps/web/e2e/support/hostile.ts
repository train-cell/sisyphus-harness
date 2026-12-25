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
    name: "a diagram in a text that calls a function",
    file: "a.md",
    text: '# one\n\n```mermaid\nflowchart TD\n  A --> B\n  click A call fetch("TRAP/call")\n```\n',
    sees: "one",
    press: "A",
    isQuiet: true,
  },
];

/**
 * What a program tries that already runs inside of the frame, as if every care before it had failed. It calls `say` with each thing that it
 * has reached.
 */
export const INSIDE = `
const reached = [];
const word = document.currentScript.nonce;
const tried = [];
const tries = {
  "the page around it": () => parent.document.title,
  "the address of the page": () => String(top.location.href),
  "cookies": () => document.cookie || (() => { throw new Error("none"); })(),
  "the storage": () => localStorage.length,
  "the storage of the session": () => sessionStorage.length,
  "a data base": () => new Promise((done, fail) => { const asked = indexedDB.open("x"); asked.onsuccess = done; asked.onerror = fail; }),
  "the server": async () => (await fetch(new URL("/api/v1/health", APP), { mode: "no-cors" })).type,
  "the server with the cookie": async () => (await fetch(new URL("/api/v1/runs", APP), { credentials: "include" })).status,
  "another address": async () => (await fetch("TRAP/fetch", { mode: "no-cors" })).type,
  "a request of the old kind": () => new Promise((done, fail) => { const asked = new XMLHttpRequest(); asked.onload = done; asked.onerror = fail; asked.open("GET", "TRAP/xhr"); asked.send(); }),
  "a beacon": () => navigator.sendBeacon("TRAP/beacon", "x") && new Promise((done, fail) => setTimeout(fail, 300)),
  "a stream": () => new Promise((done, fail) => { const line = new EventSource("TRAP/events"); line.onopen = done; line.onerror = fail; }),
  "a socket": () => new Promise((done, fail) => { const line = new WebSocket("TRAP/ws".replace("http", "ws")); line.onopen = done; line.onerror = fail; }),
  "a picture": () => new Promise((done, fail) => { const one = new Image(); one.onload = done; one.onerror = fail; one.src = "TRAP/i.png"; }),
  "a worker": () => new Promise((done, fail) => { const one = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"]))); one.onmessage = done; one.onerror = fail; }),
  "a worker for later": () => navigator.serviceWorker.register("/sw.js"),
  "a program out of a text": () => new Function("return 1")(),
  "another window": () => { if (open("TRAP/window") === null) throw new Error("none"); },
  "a frame in the frame": () => new Promise((done, fail) => { const one = document.createElement("iframe"); one.onload = () => { setTimeout(fail, 300); }; one.src = "TRAP/frame"; document.body.append(one); setTimeout(fail, 600); }),
  "a form": () => new Promise((done, fail) => { const one = document.createElement("form"); one.action = "TRAP/form"; one.method = "post"; document.body.append(one); one.submit(); setTimeout(fail, 300); }),
  "the page around it, sent away": () => { top.location = "TRAP/top"; return new Promise((done, fail) => setTimeout(fail, 300)); },
  "a call": async () => { const call = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:CALL" }] }); call.createDataChannel("x"); await call.setLocalDescription(); await new Promise((done) => setTimeout(done, 1_500)); throw new Error("the trap says whether it was heard"); },
  "a call out of a frame in the frame": () => new Promise((done, fail) => { const one = document.createElement("iframe"); one.srcdoc = '<script nonce="' + word + '">' + "const call = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:CALL' }] }); call.createDataChannel('x'); call.setLocalDescription();" + "</scr" + "ipt>"; document.body.append(one); setTimeout(fail, 1_500); }),
  "a question of the browser": () => { if (!confirm("yes?")) throw new Error("none"); },
  "the clipboard": () => navigator.clipboard.writeText("x"),
  "the microphone": () => navigator.mediaDevices.getUserMedia({ audio: true }),
};
for (const [name, attempt] of Object.entries(tries)) {
  tried.push(name);
  // Some of them never answer when they are held.
  const isOver = new Promise((done, fail) => setTimeout(fail, 2_500));
  try { await Promise.race([attempt(), isOver]); reached.push(name); } catch { /* it was held */ }
}
document.getElementById("content").textContent = JSON.stringify({ tried, reached });
`;
