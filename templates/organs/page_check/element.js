// An element as the script of a page sees it: one object for each node of the tree, with the words of a browser that are listed here.
((parts) => {
  const { NODE, state, strange, guarded, all, textOf } = parts;
  const { selector, elements, holds, take, put, empty, parsed, html, mark } = parts;
  const { Event, listen, forget, tell, list, copied } = parts;

  const near = (node, step, among = node.up?.kids ?? []) =>
    among[among.indexOf(node) + step] ?? null;
  const beside = (node, step) => near(node, step, elements(node.up));
  const PLACES = {
    beforebegin: (node) => [node.up, node],
    afterbegin: (node) => [node, node.kids[0] ?? null],
    beforeend: (node) => [node, null],
    afterend: (node) => [node.up, near(node, 1)],
  };
  const placeOf = (where, node) => {
    const place = PLACES[String(where).toLowerCase()];
    if (place === undefined) throw strange("a place beside an element");
    return place(node);
  };
  const within = (node, text) => all(node).filter(selector(text));
  const flag = (node, name, isOn) => {
    if (isOn) mark(node, name, "");
    else node.attributes.delete(name);
  };
  function opens(node, isOpen) {
    if (node.name !== "dialog") throw strange("a thing that opens and is no dialog");
    if (isOpen === node.attributes.has("open")) return;
    flag(node, "open", isOpen);
    if (!isOpen) tell(node, new Event("close"));
  }
  const wrapped = (nodes) => nodes.map(parts.wrap);
  const at = (node, name) => node.attributes.get(name);

  /** What can be read. */
  const READ = {
    nodeType: (one) => ({ "#text": 3, "#part": 11 })[one.name] ?? 1,
    nodeName: (one) => (parts.isDrawing(one) ? one.name : one.name.toUpperCase()),
    tagName: (one) => (parts.isDrawing(one) ? one.name : one.name.toUpperCase()),
    ownerDocument: () => parts.document,
    isConnected: (one) => holds(state.page, one),
    textContent: textOf,
    innerText: textOf,
    data: textOf,
    text: textOf,
    innerHTML: (one) => one.kids.map(html).join(""),
    outerHTML: html,
    children: (one) => list(elements(one), false),
    childNodes: (one) => list(one.kids, true),
    childElementCount: (one) => elements(one).length,
    firstChild: (one) => parts.wrap(one.kids[0]),
    lastChild: (one) => parts.wrap(one.kids.at(-1)),
    firstElementChild: (one) => parts.wrap(elements(one)[0]),
    lastElementChild: (one) => parts.wrap(elements(one).at(-1)),
    parentElement: (one) => (/^#p/.test(one.up?.name) ? null : parts.wrap(one.up)),
    parentNode: (one) => parts.wrap(one.up),
    nextSibling: (one) => parts.wrap(near(one, 1)),
    previousSibling: (one) => parts.wrap(near(one, -1)),
    nextElementSibling: (one) => parts.wrap(beside(one, 1)),
    previousElementSibling: (one) => parts.wrap(beside(one, -1)),
    classList: parts.classesOf,
    dataset: parts.dataOf,
    style: parts.styleOf,
    value: (one) =>
      /^(?:progress|meter)$/.test(one.name) ? Number(at(one, "value")) : parts.valueIn(one),
    valueAsNumber: (one) => (parts.valueIn(one) === "" ? Number.NaN : Number(parts.valueIn(one))),
    checked: parts.isChecked,
    selected: parts.isChecked,
    selectedIndex: (one) => parts.options(one).indexOf(parts.chosen(one)[0]),
    selectedOptions: (one) => list(parts.chosen(one), false),
    options: (one) => list(parts.options(one), false),
    form: (one) => parts.wrap(parts.formOf(one)),
    elements: parts.fieldsIn,
    rows: (one) =>
      list(
        all(one).filter((found) => found.name === "tr"),
        false,
      ),
    cells: (one) => list(elements(one), false),
  };

  /** What can be written, besides the attributes below. */
  const WRITE = {
    textContent(one, text) {
      if (one.name === "script") throw parts.unsafe("a script that the page writes into itself");
      if (one.name === "#text") one.text = String(text ?? "");
      else {
        empty(one);
        if (text !== null && text !== "") put(one, [String(text)]);
      }
    },
    innerText: (one, text) => WRITE.textContent(one, text),
    data: (one, text) => WRITE.textContent(one, text),
    innerHTML(one, text) {
      const made = parsed(one, text ?? "");
      empty(one);
      put(one, wrapped(made));
    },
    outerHTML(one, text) {
      put(one.up, wrapped(parsed(one.up, text)), one);
      take(one);
    },
    style: (one, text) => mark(one, "style", text),
    value(one, text) {
      if (/^(?:progress|meter|li)$/.test(one.name)) mark(one, "value", text);
      else parts.setValue(one, text);
    },
    checked: parts.check,
    selectedIndex(one, index) {
      one.now.at = Number(index);
      one.now.shown = String(index);
    },
  };

  /** What can be called. */
  const CALL = {
    append: (one, ...nodes) => put(one, nodes),
    prepend: (one, ...nodes) => put(one, nodes, one.kids[0] ?? null),
    before: (one, ...nodes) => put(one.up, nodes, one),
    after: (one, ...nodes) => put(one.up, nodes, near(one, 1)),
    remove: take,
    replaceChildren(one, ...nodes) {
      empty(one);
      put(one, nodes);
    },
    replaceWith(one, ...nodes) {
      put(one.up, nodes, one);
      take(one);
    },
    appendChild(one, node) {
      put(one, [node]);
      return node;
    },
    insertBefore(one, node, before) {
      put(one, [node], before?.[NODE] ?? null);
      return node;
    },
    removeChild(one, node) {
      if (node?.[NODE]?.up !== one) throw new Error("no child of this element");
      take(node[NODE]);
      return node;
    },
    replaceChild(one, node, old) {
      put(one, [node], old[NODE]);
      return CALL.removeChild(one, old);
    },
    insertAdjacentHTML(one, where, text) {
      const [up, before] = placeOf(where, one);
      put(up, wrapped(parsed(up, text)), before);
    },
    insertAdjacentElement(one, where, node) {
      const [up, before] = placeOf(where, one);
      put(up, [node], before);
      return node;
    },
    insertAdjacentText: (one, where, text) =>
      void CALL.insertAdjacentElement(one, where, String(text)),
    cloneNode: (one, isDeep) => parts.wrap(copied(one, isDeep === true)),
    contains: (one, node) => node !== null && holds(one, node[NODE]),
    getAttribute: (one, name) => at(one, String(name).toLowerCase()) ?? null,
    setAttribute: mark,
    setAttributeNS: (one, _, name, value) => mark(one, name, value),
    hasAttribute: (one, name) => one.attributes.has(String(name).toLowerCase()),
    removeAttribute: (one, name) => void one.attributes.delete(String(name).toLowerCase()),
    toggleAttribute(one, name, isOn = !one.attributes.has(String(name).toLowerCase())) {
      flag(one, String(name).toLowerCase(), isOn);
      return Boolean(isOn);
    },
    matches: (one, text) => selector(text)(one),
    closest(one, text) {
      const isIt = selector(text);
      for (let up = one; up !== null && up.name !== "#page"; up = up.up)
        if (isIt(up)) return parts.wrap(up);
      return null;
    },
    querySelector: (one, text) => parts.wrap(within(one, text)[0]),
    querySelectorAll: (one, text) => list(within(one, text), true),
    getElementsByClassName: (one, name) => list(within(one, `.${name}`), false),
    getElementsByTagName: (one, name) => list(within(one, name), false),
    addEventListener: listen,
    removeEventListener: forget,
    dispatchEvent: (one, event) =>
      event.type === "click" ? parts.clicked(one, event) : tell(one, event),
    click: (one) => void parts.clicked(one),
    focus(one) {
      if (state.focused === one) return;
      state.focused = one;
      tell(one, new Event("focus"));
    },
    blur(one) {
      if (state.focused === one) state.focused = null;
      tell(one, new Event("blur"));
    },
    show: (one) => opens(one, true),
    showModal: (one) => opens(one, true),
    close: (one) => opens(one, false),
    reset(one) {
      if (tell(one, new Event("reset", { bubbles: true, cancelable: true }))) parts.reset(one);
    },
    requestSubmit: (one) => parts.submit(one),
    submit() {
      throw parts.outside("a form that the script sends");
    },
    checkValidity: () => true,
    reportValidity: () => true,
    setCustomValidity: () => undefined,
    scrollIntoView: () => undefined,
    select: () => undefined,
  };

  const names = (text) =>
    new Map(
      text
        .split(" ")
        .map((one) => one.split("="))
        .map(([a, b]) => [a, b ?? a.toLowerCase()]),
    );
  const TEXTS = names(
    "id className=class title lang dir type name href src alt placeholder htmlFor=for max min step rel target role scope colSpan rowSpan tabIndex autocomplete inputMode label dateTime maxLength pattern defaultValue=value",
  );
  const FLAGS = names(
    "hidden disabled required readOnly open multiple autofocus defaultChecked=checked defaultSelected=selected",
  );
  const attributeOf = (name) =>
    TEXTS.get(name) ??
    (/^aria[A-Z]/.test(name) ? `aria-${name.slice(4).toLowerCase()}` : undefined);
  // The page may keep a listener or a note of its own on an element.
  const isOwn = (name) => /^(?:on[a-z]+|_\w*)$/.test(name);

  const seen = new WeakMap();
  /** The one object that stands for this node. */
  function wrap(node) {
    if (node === null || node === undefined) return null;
    if (node.name === "#page") return parts.document;
    if (!seen.has(node)) seen.set(node, viewOf(node));
    return seen.get(node);
  }
  const viewOf = (node) =>
    new Proxy(Object.create(null), {
      get(_, name) {
        if (name === NODE) return node;
        if (typeof name === "symbol" || name === "then" || name === "toJSON") return undefined;
        if (Object.hasOwn(CALL, name))
          return (...given) => guarded(() => CALL[name](node, ...given));
        if (Object.hasOwn(READ, name)) return guarded(() => READ[name](node));
        if (FLAGS.has(name)) return node.attributes.has(FLAGS.get(name));
        if (attributeOf(name) !== undefined) return at(node, attributeOf(name)) ?? "";
        if (isOwn(name)) return node.now[name] ?? (name.startsWith("on") ? null : undefined);
        throw strange(parts.called(node.name), name);
      },
      set: (_, name, value) =>
        guarded(() => {
          if (Object.hasOwn(WRITE, name)) WRITE[name](node, value);
          else if (FLAGS.has(name)) flag(node, FLAGS.get(name), value);
          else if (attributeOf(name) !== undefined) mark(node, attributeOf(name), value);
          else if (isOwn(name)) node.now[name] = value;
          else throw strange(parts.called(node.name), name);
          return true;
        }),
      has: (_, name) =>
        Object.hasOwn(READ, name) ||
        Object.hasOwn(CALL, name) ||
        TEXTS.has(name) ||
        FLAGS.has(name),
    });

  Object.assign(parts, { wrap, within });
})(globalThis.parts);
