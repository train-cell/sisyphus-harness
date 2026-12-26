// The document and the window of the page. What sends something, opens something or turns a text into a program is refused by its name, and
// what is missing here is missing for the page as well.
((parts) => {
  const { state, strange, guarded, all, textOf, unsafe, outside } = parts;
  const { Event, listen, forget, tell, list, known, wrap, within } = parts;

  const only = (name) =>
    all(state.page).find((one) => one.name === name && !parts.isDrawing(one.up)) ?? null;
  const make = (name) => {
    const made = parts.element(String(name).toLowerCase(), null);
    parts.allowed(made.name, made);
    return wrap(made);
  };
  const inPage = {
    get documentElement() {
      return wrap(only("html"));
    },
    get head() {
      return wrap(only("head"));
    },
    get body() {
      return wrap(only("body"));
    },
    get title() {
      return textOf(only("title")).trim();
    },
    set title(text) {
      wrap(only("title")).textContent = text;
    },
    get activeElement() {
      return wrap(state.focused ?? only("body"));
    },
    readyState: "loading",
    hidden: false,
    visibilityState: "visible",
    nodeType: 9,
    getElementById: (id) =>
      wrap(all(state.page).find((one) => one.attributes.get("id") === String(id))),
    querySelector: (text) => wrap(within(state.page, text)[0]),
    querySelectorAll: (text) => list(within(state.page, text), true),
    getElementsByClassName: (name) => list(within(state.page, `.${name}`), false),
    getElementsByTagName: (name) => list(within(state.page, name), false),
    getElementsByName: (name) => list(within(state.page, `[name="${name}"]`), true),
    createElement: make,
    createElementNS(_, name) {
      const made = parts.element(String(name), null);
      return wrap(made);
    },
    createTextNode: (text) => wrap(parts.letters(String(text), null)),
    createDocumentFragment: () => wrap(parts.element("#part", null)),
    addEventListener: (type, act, how) => listen(parts.document, type, act, how),
    removeEventListener: (type, act) => forget(parts.document, type, act),
    dispatchEvent: (event) => tell(parts.document, event),
    write() {
      throw unsafe("document.write turns a text into the page");
    },
  };
  inPage.writeln = inPage.write;
  const document = new Proxy(inPage, {
    get(one, name) {
      if (typeof name === "symbol" || name === "then" || name === "toJSON" || name === "kids")
        return undefined;
      if (/^on[a-z]+$/i.test(name)) return one[name] ?? null;
      if (!(name in one)) throw strange("document", name);
      return typeof one[name] === "function"
        ? (...given) => guarded(() => one[name](...given))
        : guarded(() => one[name]);
    },
    set(one, name, value) {
      if (name !== "title" && !/^on[a-z]+$/.test(name)) throw strange("document", name);
      guarded(() => {
        one[name] = value;
      });
      return true;
    },
  });

  const window = globalThis;
  const quiet = () => undefined;
  const sending = (name) =>
    function sent() {
      throw parts.keep(outside(name));
    };
  /** Four kinds of functions, and the word above each of them makes a program from a text. */
  function makesProgram() {
    throw parts.keep(unsafe("Function turns a text into a program"));
  }
  makesProgram.prototype = Object.getPrototypeOf(quiet);
  for (const one of [() => {}, async () => {}, function* () {}, async function* () {}])
    Object.defineProperty(Object.getPrototypeOf(one), "constructor", { value: makesProgram });
  const RealDate = Date;
  const START = RealDate.UTC(2026, 0, 5, 9, 30);
  /** The same page gets the same answer at every hour, so its clock and its chance are always the same. */
  class PageDate extends RealDate {
    constructor(...given) {
      if (given.length === 0) super(START + state.clock);
      else super(...given);
    }
    static now() {
      return START + state.clock;
    }
  }
  let chance = 1;
  Math.random = () => {
    chance = (chance * 48271) % 2147483647;
    return chance / 2147483647;
  };
  /** What stands in a form when it is sent. */
  class FormData {
    constructor(form) {
      const fields = form ? parts.fieldsOf(form[parts.NODE]) : [];
      this.pairs = fields
        .filter(
          (one) =>
            one.attributes.get("name") && one.name !== "button" && !one.attributes.has("disabled"),
        )
        .filter((one) => !parts.isBox(one) || parts.isChecked(one))
        .map((one) => [one.attributes.get("name"), parts.valueIn(one)]);
    }
    get(name) {
      return this.pairs.find(([one]) => one === name)?.[1] ?? null;
    }
    getAll(name) {
      return this.pairs.filter(([one]) => one === name).map(([, value]) => value);
    }
    has(name) {
      return this.pairs.some(([one]) => one === name);
    }
    entries() {
      return this.pairs[Symbol.iterator]();
    }
    [Symbol.iterator]() {
      return this.pairs[Symbol.iterator]();
    }
  }
  const inWindow = {
    window,
    self: window,
    document,
    Event,
    CustomEvent: Event,
    KeyboardEvent: Event,
    MouseEvent: Event,
    InputEvent: Event,
    FormData,
    Date: PageDate,
    addEventListener: (type, act, how) => listen(window, type, act, how),
    removeEventListener: (type, act) => forget(window, type, act),
    dispatchEvent: (event) => tell(window, event),
    setTimeout: (act, wait, ...given) => parts.later(act, wait, false, given),
    setInterval: (act, wait, ...given) => parts.later(act, wait, true, given),
    requestAnimationFrame: (act) => parts.later(() => act(state.clock), 16, false, []),
    clearTimeout: parts.stop,
    clearInterval: parts.stop,
    cancelAnimationFrame: parts.stop,
    queueMicrotask: (act) => void Promise.resolve().then(act),
    performance: known({ now: () => state.clock }, "performance"),
    console: known(
      { log: quiet, info: quiet, warn: quiet, error: quiet, debug: quiet, table: quiet },
      "console",
    ),
    navigator: known(
      {
        language: "el",
        languages: ["el", "en"],
        onLine: false,
        userAgent: "page-check",
        sendBeacon: sending("sendBeacon"),
      },
      "navigator",
    ),
    // The preview has no boxes of the browser, and nobody would answer them.
    alert: quiet,
    confirm: () => false,
    prompt: () => null,
    matchMedia: () => ({ matches: false, addEventListener: quiet, removeEventListener: quiet }),
    scrollTo: quiet,
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 1,
    fetch: sending("fetch"),
    open: sending("window.open"),
    postMessage: sending("postMessage"),
    eval() {
      throw parts.keep(unsafe("eval turns a text into a program"));
    },
    event: undefined,
    Function: makesProgram,
  };
  for (const name of [
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "Worker",
    "SharedWorker",
    "Image",
    "Audio",
    "FontFace",
    "BroadcastChannel",
    "RTCPeerConnection",
    "WebTransport",
    "Notification",
  ])
    inWindow[name] = sending(name);
  for (const [name, value] of Object.entries(inWindow))
    Object.defineProperty(window, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  const address = {
    hash: "",
    href: "about:srcdoc",
    search: "",
    pathname: "srcdoc",
    protocol: "about:",
  };
  for (const name of ["reload", "assign", "replace"]) address[name] = sending(`location.${name}`);
  const location = new Proxy(known(address, "location"), {
    set(_, name, value) {
      if (name !== "hash") sending("a new address for the page")();
      address.hash = String(value);
      return true;
    },
  });
  Object.defineProperty(window, "location", { get: () => location, set: sending("location =") });
  // In a browser a page may take every one of these names for itself, but not `top`.
  for (const name of ["parent", "top", "opener", "frames"])
    Object.defineProperty(window, name, {
      get: sending(name),
      set: quiet,
      configurable: name !== "top",
    });

  /** The page has been read, and then everything in it is there. */
  function ready() {
    inPage.readyState = "interactive";
    tell(document, new Event("DOMContentLoaded", { bubbles: true }));
    inPage.readyState = "complete";
    tell(window, new Event("load"));
  }

  Object.assign(parts, { document, window, ready });
})(globalThis.parts);
