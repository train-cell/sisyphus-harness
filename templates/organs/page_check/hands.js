// The hands that use the page: each control is used as a person uses it, with everything that a browser does before and after. `play.mjs` asks
// for one step after the other.
((parts) => {
  const { state, strange, all, textOf, elements, outside, Event, tell, wrap } = parts;

  const typeOf = (node) =>
    (node.attributes.get("type") ?? (node.name === "button" ? "submit" : "text")).toLowerCase();
  /** A link to nowhere is a button that somebody has drawn. */
  const isNowhere = (node) =>
    node.name === "a" && /^\s*#?\s*$/.test(node.attributes.get("href") ?? "x");
  const isPress = (node) =>
    /^(?:button|summary)$/.test(node.name) ||
    isNowhere(node) ||
    node.attributes.get("role") === "button" ||
    (node.attributes.has("onclick") && !/^(?:input|select|textarea)$/.test(node.name)) ||
    (node.name === "input" && /^(?:button|submit|reset)$/.test(typeOf(node)));
  const isField = (node) =>
    /^(?:input|select|textarea)$/.test(node.name) && !isPress(node) && typeOf(node) !== "hidden";
  const isOut = (node) =>
    node.attributes.has("hidden") ||
    /(?:^|;)\s*display\s*:\s*none/i.test(node.attributes.get("style") ?? "");
  /** Whether a hand reaches it: neither it nor what it stands in is hidden, closed or switched off. */
  function isReachable(node) {
    if (node.attributes.has("disabled")) return false;
    for (let one = node; one.name !== "#page"; one = one.up) {
      if (isOut(one) || (one.name === "fieldset" && one.attributes.has("disabled"))) return false;
      const isClosed =
        (one.up.name === "details" || one.up.name === "dialog") && !one.up.attributes.has("open");
      if (isClosed && one.name !== "summary") return false;
    }
    return true;
  }
  const controls = () =>
    all(state.page).filter((one) => (isPress(one) || isField(one)) && isReachable(one));

  const bubbling = (type, more = {}) =>
    new Event(type, { bubbles: true, cancelable: true, isTrusted: true, ...more });
  const key = (node, name) => {
    const code = { " ": "Space", Enter: "Enter" }[name] ?? `Key${name.toUpperCase()}`;
    const keyCode = name === "Enter" ? 13 : name.toUpperCase().charCodeAt(0);
    const more = { key: name, code, keyCode, which: keyCode };
    const goesOn = tell(node, bubbling("keydown", more));
    tell(node, bubbling("keyup", more));
    return goesOn;
  };
  function submit(form, by = null) {
    if (tell(form, bubbling("submit", { submitter: wrap(by) })))
      throw parts.keep(outside("a form that nobody holds back is sent"));
  }
  /** The script itself has clicked. A person may follow a link to another place, but a page that follows it alone sends something. */
  function clicked(node, event) {
    if (!click(node, event)) return false;
    for (let one = node; one !== null; one = one.up) {
      if (one.name !== "a" || !one.attributes.has("href")) continue;
      parts.look(one);
      if (!one.attributes.get("href").startsWith("#"))
        throw outside("a link that the script follows");
    }
    return true;
  }
  /** A click with everything that a browser does after it. The answer says whether somebody has held it back. */
  function click(node, event = bubbling("click")) {
    if (node.attributes.has("disabled")) return false;
    const isBox = node.name === "input" && parts.isBox(node);
    const before = isBox && parts.isChecked(node);
    if (isBox) {
      node.now.checked = typeOf(node) === "radio" ? true : !before;
      if (typeOf(node) === "radio") parts.freeOthers(node);
    }
    const goesOn = tell(node, event);
    if (isBox) {
      if (!goesOn) node.now.checked = before;
      else if (parts.isChecked(node) !== before) {
        tell(node, bubbling("input"));
        tell(node, bubbling("change"));
      }
      return goesOn;
    }
    if (!goesOn) return false;
    if (node.name === "summary") {
      const { attributes } = node.up;
      if (attributes.has("open")) attributes.delete("open");
      else attributes.set("open", "");
      tell(node.up, new Event("toggle"));
    }
    const form = parts.formOf(node);
    if (form !== null && /^(?:button|input)$/.test(node.name)) {
      if (typeOf(node) === "submit") submit(form, node);
      if (typeOf(node) === "reset") wrap(form).reset();
    }
    return true;
  }

  const GIVEN = {
    text: "Μήλα",
    search: "Μήλα",
    email: "a@example.org",
    url: "https://example.org",
    tel: "2100000000",
    password: "Μήλα 1",
  };
  const TIMES = {
    date: "2026-02-03",
    time: "10:45",
    month: "2026-02",
    week: "2026-W06",
    "datetime-local": "2026-02-03T10:45",
    color: "#336699",
  };
  /** What a person could fill in here, and it is another value than the one that stands there. */
  function another(node) {
    const type = node.name === "textarea" ? "text" : typeOf(node);
    const now = parts.valueIn(node);
    if (type === "number" || type === "range") {
      const number = (name, other) =>
        node.attributes.get(name) ? Number(node.attributes.get(name)) : other;
      const step = number("step", 1) || 1;
      const value =
        now === "" ? (type === "range" ? 50 : number("min", 1) + step) : Number(now) + step;
      return String(
        value > number("max", Number.POSITIVE_INFINITY)
          ? Math.max(number("min", 0), number("max", 0) - step)
          : value,
      );
    }
    if (TIMES[type] !== undefined) return TIMES[type];
    if (GIVEN[type] === undefined || node.attributes.has("pattern"))
      throw strange(`a field of the type ${parts.missing(type) ?? "that it has"}`);
    return now === GIVEN[type] ? `${now} 2` : GIVEN[type];
  }
  const isWritten = (node) => node.name !== "select" && isField(node) && !parts.isBox(node);
  /** Fills in one field. The answer is false when nothing came into it. */
  function fill(node) {
    if (node.attributes.has("readonly")) return false;
    tell(node, bubbling("click"));
    if (node.name === "select") {
      const values = parts.options(node);
      const next = values.findIndex(
        (one) =>
          !parts.isChecked(one) && !one.attributes.has("disabled") && parts.optionValue(one) !== "",
      );
      if (next === -1) return false;
      node.now.at = next;
    } else {
      const value = another(node);
      if (!key(node, value.at(-1))) return false;
      node.now.value = value;
    }
    tell(node, bubbling("input", { data: null }));
    tell(node, bubbling("change"));
    return true;
  }
  /** What an event says that no hand makes here: a wheel, a finger, a message, something that is dropped or pasted. */
  const held = { getData: () => "x", setData: () => undefined, files: [], items: [], types: [] };
  const wheel = { deltaX: 0, deltaY: 100, touches: [{ clientX: 1, clientY: 1 }] };
  const others = { ...wheel, data: "x", state: null, key: "Escape", code: "Escape" };
  Object.assign(others, { dataTransfer: held, clipboardData: held });
  /** The key that ends a line sends the form, as if somebody had pressed its button. Without a button it does so in a form with one line. */
  function enter(node) {
    const form = parts.formOf(node);
    if (!key(node, "Enter") || form === null) return;
    const first = parts.fieldsOf(form).find((one) => isPress(one) && typeOf(one) === "submit");
    if (first !== undefined) click(first);
    else if (
      parts.fieldsOf(form).filter((one) => isWritten(one) && one.name === "input").length === 1
    )
      submit(form);
  }
  function use(node) {
    tell(node, bubbling("pointerdown"));
    tell(node, bubbling("mousedown"));
    wrap(node).focus();
    tell(node, bubbling("pointerup"));
    tell(node, bubbling("mouseup"));
    if (isPress(node) || parts.isBox(node)) click(node);
    else if (fill(node) && node.name === "input") enter(node);
    // Whoever is no real button has to listen to the keyboard as well, and a page may have thought of that alone.
    if (isPress(node) && !/^(?:button|input|summary)$/.test(node.name)) key(node, "Enter");
  }

  // ---------- one step after the other ----------

  /**
   * A control is known again by its id, or by its place when it has none: a page may draw its controls anew at each use. The first word is
   * told to whoever asks, so it is one of ours.
   */
  const keyOf = (node) => {
    const name = isNowhere(node) ? 'a[href="#"]' : parts.called(node.name);
    if (node.attributes.has("id")) return `${name} #${node.attributes.get("id")}`;
    const way = [];
    for (let one = node; one.name !== "#page"; one = one.up)
      way.unshift(elements(one.up).indexOf(one));
    return `${name} ${way.join(".")}`;
  };
  const WINDOWS = parts.words(
    "onload onunload onbeforeunload onpageshow onpagehide onresize onscroll onhashchange onpopstate onmessage onfocus onblur onerror",
  );
  let found = [];
  const acts = {
    /** The scripts of the page, the listeners in its attributes and its styles, for the one who can compile and compare them. */
    open(html) {
      state.page = parts.read(html);
      parts.whole(state.page);
      found = all(state.page);
      const said = found.flatMap((one, at) =>
        [...one.attributes]
          .filter(([name]) => name.startsWith("on"))
          .map(([name, code]) => ({ at, name, code })),
      );
      const looks = found.map((one) =>
        one.name === "style" ? textOf(one) : (one.attributes.get("style") ?? ""),
      );
      return { programs: found.filter(isProgram).map(textOf), said, looks: looks.filter(Boolean) };
    },
    listen(at, name, act) {
      // What the body hears of the page as a whole is heard by the window.
      const isWhole = found[at].name === "body" && WINDOWS.has(name);
      (isWhole ? parts.window : found[at].now)[name] = act;
    },
    ready: parts.ready,
    seen: () => parts.seen(state.page),
    wait: parts.wait,
    tick: parts.tick,
    controls: () => controls().map(keyOf),
    use(key) {
      const node = controls().find((one) => keyOf(one) === key);
      if (node !== undefined) use(node);
      return node !== undefined;
    },
    /** Writes something into each field that is still empty, or something else into each, as somebody does before a button is pressed. */
    fill(isEach) {
      const chosen = new Set();
      for (const one of controls()) {
        if (isWritten(one) && (isEach || parts.valueIn(one) === "")) fill(one);
        // Of the circles that belong together another one is chosen, so that the first one can be chosen again.
        const group = one.attributes.get("name");
        if (!isEach || typeOf(one) !== "radio" || parts.isChecked(one) || chosen.has(group))
          continue;
        chosen.add(group);
        click(one);
      }
    },
    /** Tells everybody who listens to anything, once. One that breaks does not keep the next one from hearing. */
    others() {
      for (const [place, type] of parts.listening().slice(0, 300))
        try {
          tell(place, bubbling(type, others));
        } catch (error) {
          // intentionally ignored: only what is loaded, sent or unsafe counts here, and that was kept
          if (parts.isRefusal(error)) parts.keep(error);
        }
    },
    /** Everything that can be seen, without what a hand has filled in. */
    shown() {
      const nodes = all(state.page);
      for (const one of nodes) parts.look(one);
      const fields = nodes.map((one, at) => [at, one.now.shown ?? null, one.now.isMarked ?? null]);
      return (
        parts.html(state.page) +
        JSON.stringify(fields.filter(([, a, b]) => a !== null || b !== null))
      );
    },
  };
  function isProgram(node) {
    if (node.name !== "script") return false;
    const type = (node.attributes.get("type") ?? "").trim().toLowerCase();
    if (type === "" || /^(?:text|application)\/(?:java|ecma)script$/.test(type)) return true;
    if (type === "application/json" || type === "application/ld+json") return false;
    throw strange(`a script of the type ${parts.missing(type) ?? "that it has"}`);
  }

  Object.assign(parts, { clicked, submit, acts });
})(globalThis.parts);
