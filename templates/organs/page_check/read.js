// Reads HTML into a tree, for the page itself and for every text that its script puts in as HTML. It knows a part of the standard. What it
// does not know, and what a browser would repair without a word, is a refusal: a repaired page is another one than the one that was read.
// It runs in the same place as the script of the page (`play.mjs`), so nothing in here belongs to the program around it.
((parts) => {
  const { refuse, words, decoded, placesOf, isForeign } = parts;

  const EMPTY = words("area br col hr img input link meta source track wbr");
  const DRAWN = words(
    "svg g path rect circle ellipse line polyline polygon text tspan defs use symbol marker clippath lineargradient radialgradient stop title desc",
  );
  const BLOCK = words(
    "address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html li main menu nav ol p pre section table ul",
  );
  const OTHER = words(
    "a abbr audio b bdi bdo br button caption cite code col colgroup data datalist del dfn em head i img input ins kbd label legend link map area mark meta meter optgroup option output picture progress q rp rt ruby s samp script search select slot small source span strong style sub summary sup svg tbody td template textarea tfoot th thead time title tr track u var video wbr",
  );
  // Whoever is inside of the first cannot hold the second: a browser ends one of them early, or moves the other away.
  const NEVER = { a: "a", button: "button a input select textarea", form: "form", option: "*" };
  // The only places of the parts of a table, of a list and of a choice.
  const ONLY_IN = {
    tr: "tbody thead tfoot",
    td: "tr",
    th: "tr",
    tbody: "table",
    thead: "table",
    tfoot: "table",
    caption: "table",
    colgroup: "table",
    col: "colgroup",
    li: "ul ol menu",
    dt: "dl div",
    dd: "dl div",
    option: "select datalist optgroup",
    optgroup: "select",
    summary: "details",
    legend: "fieldset",
    figcaption: "figure",
    head: "html",
    body: "html",
  };
  // And what these hold is nothing else.
  const HOLDS_ONLY = {
    table: "caption colgroup thead tbody tfoot",
    thead: "tr",
    tbody: "tr",
    tfoot: "tr",
    tr: "td th",
    ul: "li",
    ol: "li",
    menu: "li",
    select: "option optgroup",
    colgroup: "col",
    html: "head body",
    head: "meta title style script link",
  };
  // Browsers read what stands in these in a way of their own, and people have used the difference to hide a script.
  const HIDDEN_WAYS = words(
    "template noscript noembed noframes xmp plaintext listing math foreignobject annotation-xml slot",
  );
  const FRAMES = words("iframe frame frameset object embed base applet portal");
  const broken = (what) => refuse("ERR_PAGE_BROKEN", what);
  const foreign = (what) =>
    refuse("ERR_PAGE_UNSAFE", `${what}: a text of somebody else has become markup`);

  // With these a browser does something that nobody here would do, or leaves something out.
  const STRANGE = words("popover popovertarget commandfor is nomodule");
  const DRAWING = words("svg");
  /** A name of the page only when it is one of ours: any other could be a word of a stranger. */
  const LISTS = [EMPTY, DRAWN, BLOCK, OTHER, HIDDEN_WAYS, FRAMES, words("canvas center font")];
  const called = (name) => (LISTS.some((one) => one.has(name)) ? name : "an element");
  const LINE = words("p");
  const isHeading = (name) => /^h[1-6]$/.test(name);
  const inside = (node, names) => {
    for (let at = node; at !== null; at = at.up) if (names.has(at.name)) return true;
    return false;
  };

  /** Refuses an element that has no place in a page, wherever it stands. */
  function allowed(name, up) {
    const isDrawn = inside(up, DRAWING);
    // `linearGradient` is written small in the lists.
    const isKnown = isDrawn ? DRAWN.has(name.toLowerCase()) : BLOCK.has(name) || OTHER.has(name);
    if (FRAMES.has(name))
      throw refuse("ERR_PAGE_OUTSIDE", `${name}: another page has no place here`);
    if (HIDDEN_WAYS.has(name) || (isDrawn && (name === "script" || name === "style")))
      throw refuse("ERR_PAGE_UNSAFE", `${name}: browsers read what stands in it in another way`);
    if (!isKnown) throw broken(`${called(name)} has no place here, or this check does not know it`);
  }

  /** Refuses what a browser would repair: an element in a text that cannot stand below `up`. */
  function fits(name, up) {
    if (inside(up, DRAWING) || up.name === "") return;
    const isWrong =
      (up.name === "#page" && name !== "html") ||
      (Object.hasOwn(ONLY_IN, name) && !words(ONLY_IN[name]).has(up.name)) ||
      (Object.hasOwn(HOLDS_ONLY, up.name) && !words(HOLDS_ONLY[up.name]).has(name)) ||
      // A browser ends the line before the block, and the heading before the next one.
      (BLOCK.has(name) && inside(up, LINE)) ||
      (isHeading(name) && isHeading(up.name));
    const only = Object.hasOwn(ONLY_IN, name) ? `, only in ${ONLY_IN[name]}` : "";
    if (isWrong) throw broken(`${name} cannot stand in ${up.name.replace("#", "the ")}${only}`);
    for (let at = up; at !== null; at = at.up) {
      const no = Object.hasOwn(NEVER, at.name) ? NEVER[at.name] : "";
      if (no === "*" || words(no).has(name)) throw broken(`${name} cannot stand in ${at.name}`);
    }
  }

  const element = (name, up) => ({ name, up, attributes: new Map(), kids: [], text: "", now: {} });
  const letters = (text, up) => ({
    name: "#text",
    up,
    attributes: new Map(),
    kids: [],
    text,
    now: {},
  });

  // Only these four are a space between two attributes. Another one belongs to the word beside it, so here it stands in no tag.
  const TAG =
    /<([a-z][a-z0-9-]*)((?:[ \t\n\f]+[^\s"'<>/=]+(?:[ \t\n\f]*=[ \t\n\f]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)[ \t\n\f]*(\/?)>/iy;
  const PART = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const END = /<\/([a-z][a-z0-9-]*)[ \t\n\f]*>/iy;
  const NOTE = /<!--(?!-?>)(?:(?!<!--|--!>|-->)[\s\S])*-->/y;

  let reached = () => 0;
  /** Reads a page, or with `below` the text that a script puts into this element. What is wrong with a page is told with its line. */
  function read(html, below = null) {
    try {
      return treeOf(html, below);
    } catch (error) {
      const at = reached();
      if (below === null && parts.isRefusal(error) && at < html.length)
        parts.add(error, ` in line ${html.slice(0, at).split("\n").length} of the page`);
      throw error;
    }
  }
  function treeOf(html, below) {
    const top = below === null ? element("#page", null) : element(below.name, below.up);
    if (html.includes("\0") || html.includes("\r")) throw broken("a sign that a browser changes");
    let at = 0;
    reached = () => at;
    if (below === null) {
      const begin = /^\s*<!doctype html>/i.exec(html);
      if (begin === null) throw broken("the page has to begin with <!doctype html>");
      at = begin[0].length;
    }
    const places = placesOf(html);
    let open = top;
    const find = (what) => {
      what.lastIndex = at;
      const found = what.exec(html);
      if (found !== null) at = what.lastIndex;
      return found;
    };
    while (at < html.length) {
      const next = html.indexOf("<", at);
      const end = next === -1 ? html.length : next;
      if (end > at) {
        const text = decoded(html.slice(at, end));
        const isOnlyHere = open.name === "#page" || Object.hasOwn(HOLDS_ONLY, open.name);
        if (text.trim() !== "" && isOnlyHere) throw broken(`text cannot stand in ${open.name}`);
        open.kids.push(letters(text, open));
        at = end;
        continue;
      }
      const from = at;
      const note = find(NOTE);
      const closed = note === null ? find(END) : null;
      const isTaken = (one) => one.from < at && one.to > from;
      if ((note !== null || closed !== null) && places.some(isTaken))
        throw foreign("a tag or a note");
      if (note !== null) continue;
      if (closed !== null) {
        const name = closed[1].toLowerCase();
        if (open.isImplied && name === "table") open = open.up;
        if (open === top) throw broken(`${called(name)} is closed and was never open`);
        if (open.name !== name)
          throw broken(`${called(name)} is closed while ${called(open.name)} is open`);
        open = open.up;
        continue;
      }
      const tag = find(TAG);
      if (tag === null) throw broken("a < that begins nothing: write &lt; for the letter itself");
      const kind = tag[1].toLowerCase();
      // The one element that may be left out here, because most tables are written without it: a browser puts it in.
      if (open.isImplied && kind !== "tr") open = open.up;
      if (open.name === "table" && kind === "tr") {
        open.kids.push(Object.assign(element("tbody", open), { isImplied: true }));
        open = open.kids.at(-1);
      }
      const made = element(kind, open);
      for (const [, name, ...values] of tag[2].matchAll(PART)) {
        const key = name.toLowerCase();
        if (STRANGE.has(key))
          throw refuse("ERR_PAGE_SCRIPT", `${key} of ${called(kind)}: this check does not know it`);
        if (made.attributes.has(key)) throw broken(`${called(made.name)} has one attribute twice`);
        made.attributes.set(key, decoded(values.find((one) => one !== undefined) ?? ""));
      }
      if (isForeign(html, places, from, at, made)) throw foreign(called(made.name));
      allowed(made.name, open);
      fits(made.name, open);
      const isEmpty = EMPTY.has(made.name);
      const isDrawn = made.name === "svg" || inside(open, DRAWING);
      if (tag[3] && !isEmpty && !isDrawn) throw broken(`${made.name} is not closed by />`);
      open.kids.push(made);
      parts.look(made);
      if (isEmpty || tag[3]) continue;
      const isCode = made.name === "script" || made.name === "style";
      if (!isDrawn && (isCode || made.name === "textarea" || made.name === "title")) {
        // A browser ends it at the name, whatever stands behind it.
        const stop = new RegExp(`</${made.name}(?=[ \\t\\n\\f/>])`, "gi");
        stop.lastIndex = at;
        const last = stop.exec(html);
        if (last === null) throw broken(`${made.name} is never closed`);
        if (places.some((one) => one.from <= last.index && one.to > last.index))
          throw foreign(`the end of ${made.name}`);
        const text = html.slice(at, last.index);
        if (isCode && text.includes("<!--")) throw broken(`a <!-- in ${made.name}`);
        made.kids.push(letters(isCode ? text : decoded(text), made));
        at = last.index;
        if (find(END) === null) throw broken(`the end of ${made.name} holds more than its name`);
        if (made.name === "style") parts.look(made);
        continue;
      }
      open = made;
    }
    if (open !== top) throw broken(`${open.name} is never closed`);
    return top;
  }

  const isEmpty = (name) => EMPTY.has(name);
  const isDrawing = (node) => inside(node, DRAWING);
  Object.assign(parts, { allowed, called, read, element, letters, isEmpty, isDrawing });
})(globalThis.parts);
