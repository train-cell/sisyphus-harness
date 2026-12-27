// Events, timers and lists for the script of a page. Everybody hears an event in the order of a browser: the element, those around it, the
// document, the window.
((parts) => {
  const { NODE, state, strange } = parts;
  /** An object that says so when somebody asks for a word that it does not have. */
  const known = (target, called) =>
    new Proxy(target, {
      get(one, name) {
        const isMissing =
          typeof name !== "symbol" && !(name in one) && name !== "then" && name !== "toJSON";
        // Nobody here knows all the words of an event that no hand makes. What comes after such a word is still looked at.
        if (isMissing && !parts.hearsOnlyDanger()) throw strange(called, name);
        const found = one[name];
        return typeof found === "function" && typeof name !== "symbol" ? found.bind(one) : found;
      },
    });

  class Event {
    constructor(type, more = {}) {
      const nothing = { target: null, currentTarget: null, defaultPrevented: false, detail: null };
      const keys = {
        key: "",
        code: "",
        keyCode: 0,
        which: 0,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
      };
      const rest = {
        bubbles: false,
        cancelable: false,
        isTrusted: false,
        repeat: false,
        button: 0,
      };
      const place = { clientX: 1, clientY: 1, pageX: 1, pageY: 1, offsetX: 1, offsetY: 1 };
      Object.assign(this, { type: String(type), ...nothing, ...keys, ...rest, ...place, ...more });
      this.isStopped = false;
      this.isOver = false;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this.isStopped = true;
    }
    stopImmediatePropagation() {
      this.isStopped = true;
      this.isOver = true;
    }
  }

  // An element is known here by its node, the document and the window by themselves.
  const heard = new WeakMap();
  const places = [];
  const listeners = (place) => heard.get(place) ?? [];
  function listen(place, type, act, how) {
    if (typeof act !== "function") throw strange("a listener that is no function");
    if (!heard.has(place)) places.push(place);
    const list = listeners(place).filter((one) => one.type !== type || one.act !== act);
    heard.set(place, [...list, { type: String(type), act, isOnce: how?.once === true }]);
  }
  const forget = (place, type, act) =>
    heard.set(
      place,
      listeners(place).filter((one) => one.type !== type || one.act !== act),
    );

  /** Everybody who listens, and to what. */
  function listening() {
    const own = (place, words) =>
      Object.keys(words)
        .filter((name) => /^on[a-z]+$/.test(name) && typeof words[name] === "function")
        .map((name) => [place, name.slice(2)]);
    return [
      ...places.flatMap((place) => listeners(place).map(({ type }) => [place, type])),
      ...parts.all(state.page).flatMap((node) => own(node, node.now)),
      ...own(parts.document, parts.document),
      ...own(parts.window, parts.window),
    ];
  }

  /** Tells everybody. The answer says whether what usually follows still follows. */
  function tell(place, given) {
    const event = given[NODE] ?? given;
    const shown = known(event, "event");
    const view = new Proxy(shown, {
      get: (one, name) => (name === NODE ? event : one[name]),
      set: (_, name, value) => Reflect.set(event, name, value),
    });
    const isNode = place.kids !== undefined;
    const way = [];
    for (let at = place; isNode && at !== null && at.name !== "#page"; at = at.up) way.push(at);
    if (place !== parts.window && (!isNode || parts.holds(state.page, place)))
      way.push(parts.document);
    if (!isNode || parts.holds(state.page, place)) way.push(parts.window);
    const seen = (one) => (one.kids === undefined ? one : parts.wrap(one));
    event.target = seen(place);
    // Old pages ask for the event under this name.
    const before = parts.window.event;
    Reflect.set(parts.window, "event", view);
    for (const one of event.bubbles ? way : way.slice(0, 1)) {
      event.currentTarget = seen(one);
      const own = one.kids === undefined ? one[`on${event.type}`] : one.now[`on${event.type}`];
      if (typeof own === "function" && own.call(event.currentTarget, view) === false)
        event.preventDefault();
      for (const { type, act, isOnce } of listeners(one)) {
        if (type !== event.type) continue;
        if (isOnce) forget(one, type, act);
        act.call(event.currentTarget, view);
        if (event.isOver) break;
      }
      if (event.isStopped) break;
    }
    Reflect.set(parts.window, "event", before);
    return !event.defaultPrevented;
  }

  /** A list of a browser is no array: what only an array can do is missing. */
  function list(nodes, isLoop) {
    const found = nodes.map(parts.wrap);
    const made = { ...found, length: found.length, item: (at) => found[at] ?? null };
    made[Symbol.iterator] = () => found[Symbol.iterator]();
    if (isLoop) {
      made.forEach = (act) => {
        for (const [at, one] of found.entries()) act(one, at, made);
      };
      made.entries = () => found.entries();
    }
    return new Proxy(made, {
      get: (one, name) => {
        if (typeof name === "symbol" || name in one || /^-?\d+$/.test(name)) return one[name];
        throw strange("a list of elements, which is no array", name);
      },
    });
  }

  // Time stands still until `tick` turns it, so the same page always does the same.
  const AHEAD = 2_000;
  let last = 0;
  function later(act, wait, every, given) {
    if (typeof act !== "function")
      throw parts.keep(parts.unsafe("a timer with a text in place of a function"));
    last += 1;
    const pause = Math.max(4, Number(wait) || 0);
    state.timers.push({ id: last, act, given, at: state.clock + pause, every: every ? pause : 0 });
    return last;
  }
  const stop = (id) => {
    state.timers = state.timers.filter((one) => one.id !== id);
  };
  /** Runs the next timer. The answer is false when two seconds are over. */
  function tick() {
    const due = state.timers.filter((one) => one.at <= state.until);
    if (due.length === 0) {
      state.clock = state.until;
      return false;
    }
    const next = due.reduce((a, b) => (b.at < a.at ? b : a));
    state.clock = Math.max(state.clock, next.at);
    if (next.every > 0) next.at += next.every;
    else stop(next.id);
    next.act(...next.given);
    return true;
  }
  const wait = () => {
    state.until = state.clock + AHEAD;
  };

  Object.assign(parts, { known, Event, listen, forget, listening, tell, list });
  Object.assign(parts, { later, stop, tick, wait });
})(globalThis.parts);
