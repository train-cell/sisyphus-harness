// What may not stand in a page: what is loaded from or sent to another place, and what turns a text into a program. The reader asks for each
// element as it comes, and so does everything with which the script of the page changes the tree. Then: whether the page is whole.
((parts) => {
  const { refuse, words } = parts;
  const outside = (what) =>
    refuse("ERR_PAGE_OUTSIDE", `${what}: the page may load and send nothing`);
  const unsafe = (what) => refuse("ERR_PAGE_UNSAFE", what);
  const broken = (what) => refuse("ERR_PAGE_BROKEN", what);
  /** What pages ask for and this check does not have. Only these words are told: any other word could be one of a stranger. */
  const MISSING = words(
    "localStorage sessionStorage indexedDB history screen crypto URL URLSearchParams Blob FileReader atob btoa structuredClone customElements MutationObserver IntersectionObserver ResizeObserver DOMParser getComputedStyle getContext animate getBoundingClientRect offsetWidth offsetHeight offsetTop offsetLeft clientWidth clientHeight scrollTop scrollLeft scrollWidth scrollHeight scrollBy scrollTo clipboard share serviceWorker geolocation mediaDevices speechSynthesis validity validationMessage files forms images cookie fonts styleSheets createRange createTreeWalker getSelection execCommand elementFromPoint composedPath showPopover hidePopover togglePopover map filter reduce some every find slice includes indexOf file image module importmap Atomics WebAssembly FinalizationRegistry",
  );
  const missing = (name) => (MISSING.has(name) ? name : null);
  /** What the script of the page asks for and this check does not have. The page could catch it, so it is kept as well. */
  const strange = (what, name) => {
    const asked = name === undefined ? "" : `${missing(name) ?? "a word that the page asks"} of `;
    return parts.keep(refuse("ERR_PAGE_SCRIPT", `this check does not know ${asked}${what}`));
  };

  const ADDRESSES = words(
    "src srcset poster data action formaction background href xlink:href ping manifest archive codebase cite longdesc attributionsrc",
  );
  /** Here a place in the same page is meant. Everywhere else it is the page itself that is loaded again, or a list of addresses begins. */
  const HERE = words("href xlink:href action formaction cite");
  const PICTURE = /^data:image\/(?:png|gif|jpeg|webp);base64,[a-z0-9+/=]*$/i;
  /** Browsers leave out what stands before an address and every tab and line break in it. */
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the ones that a browser leaves out
  const bare = (address) => address.replace(/^[\u0000-\u0020]+|[\t\n\r]/g, "").trim();

  function lookAtStyle(css) {
    // A note ends where it ends, but not inside of a string. `\75rl(` is `url(` for a browser.
    const plain = css
      .replace(
        /("(?:\\[\s\S]|[^"\\\n\f])*"?|'(?:\\[\s\S]|[^'\\\n\f])*'?)|\/\*[\s\S]*?(?:\*\/|$)/g,
        (_, string) => string ?? " ",
      )
      .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, code) =>
        String.fromCodePoint(Math.min(Number.parseInt(code, 16), 0x10ffff)),
      )
      .replace(/\\/g, "")
      .toLowerCase();
    if (/@import|image-set\(|\bsrc\(/.test(plain)) throw outside("a style");
    for (const [, address] of plain.matchAll(/url\(\s*["']?([^"')]*)/g))
      if (!address.startsWith("#") && !PICTURE.test(address)) throw outside("url( in a style");
  }

  function lookAtAddress(node, name, value) {
    const address = bare(value);
    if (/^(?:javascript|vbscript|data:text|data:image\/svg|blob)/i.test(address))
      throw unsafe(`a program stands in ${name} of ${node.name}`);
    if (HERE.has(name) && (address.startsWith("#") || address === "")) return;
    if (PICTURE.test(address) && (node.name === "img" || node.name === "image")) return;
    if (node.name !== "a" || name !== "href" || !/^https:\/\/[a-z0-9]/i.test(address))
      throw outside(`${name} of ${node.name}`);
  }

  /** One element with all its attributes, as it stands now. */
  function look(node) {
    const { name, attributes } = node;
    // What these two say is what the check has already asked for: a page of today, in letters of today.
    const equals = (attributes.get("http-equiv") ?? "x-ua-compatible").trim().toLowerCase();
    if (name === "link" || (name === "meta" && !/^(?:x-ua-compatible|content-type)$/.test(equals)))
      throw outside(name);
    if (name === "style") lookAtStyle(textOf(node));
    const isDrawn = parts.isDrawing(node);
    for (const [key, value] of attributes) {
      if (key === "srcdoc") throw unsafe("srcdoc");
      if (key === "style" || (isDrawn && /[(\\]/.test(value))) lookAtStyle(value);
      if (ADDRESSES.has(key)) lookAtAddress(node, key, value);
    }
    const address = bare(attributes.get("href") ?? "");
    const leaves = name === "a" && /^https:/i.test(address);
    if (leaves && !words((attributes.get("rel") ?? "").toLowerCase()).has("noreferrer"))
      throw outside('a link without rel="noreferrer"');
  }

  const all = (node, found = []) => {
    for (const one of node.kids) {
      if (one.name !== "#text") found.push(one);
      all(one, found);
    }
    return found;
  };
  const textOf = (node) => (node.name === "#text" ? node.text : node.kids.map(textOf).join(""));
  const HIDDEN = words("script style datalist title");
  const shown = (node) =>
    HIDDEN.has(node.name) || node.attributes.has("hidden")
      ? ""
      : node.name === "#text"
        ? node.text
        : node.kids.map(shown).join("");

  /** The name of a control, as somebody hears it who does not see the page. */
  function nameOf(node, byId) {
    const given = (key) => (node.attributes.get(key) ?? "").trim();
    const others = given("aria-labelledby")
      .split(/\s+/)
      .map((id) => (byId.has(id) ? textOf(byId.get(id)) : ""));
    const pictures = all(node).map(
      (one) => one.attributes.get("alt") ?? one.attributes.get("aria-label") ?? "",
    );
    return (
      [others.join(" "), given("aria-label"), textOf(node), pictures.join(" "), given("title")]
        .map((one) => one.trim())
        .find((one) => one !== "") ?? ""
    );
  }

  const POINTERS = words(
    "for list form aria-labelledby aria-describedby aria-controls aria-owns aria-details aria-activedescendant",
  );
  const isButton = ({ name, attributes }) =>
    name === "button" || name === "summary" || attributes.get("role") === "button";

  function whole(page) {
    const found = all(page);
    const many = (name) => found.filter((one) => one.name === name && one.up.name !== "svg").length;
    for (const name of ["html", "head", "body", "title"])
      if (many(name) !== 1) throw broken(`the page needs exactly one ${name}`);
    if (!found[0].attributes.get("lang"))
      throw broken("html has no lang, so nobody can read the page aloud");
    if (textOf(found.find((one) => one.name === "title")).trim() === "")
      throw broken("the title is empty");
    const byId = new Map();
    for (const one of found) {
      const id = one.attributes.get("id");
      if (id === undefined) continue;
      if (id === "" || /\s/.test(id) || byId.has(id))
        throw broken("an id that is empty, has a space or is there twice");
      byId.set(id, one);
    }
    for (const one of found) {
      for (const [key, value] of one.attributes) {
        const ids = POINTERS.has(key)
          ? value.split(/\s+/)
          : key === "href" && /^#./.test(value)
            ? [value.slice(1)]
            : [];
        // Every browser knows this one place without an element.
        const isThere = (id) => byId.has(id) || (key === "href" && id === "top");
        if (!ids.every(isThere)) throw broken(`${key} of ${one.name} leads to nothing`);
      }
      if (isButton(one) && nameOf(one, byId) === "") throw broken(`a ${one.name} without a name`);
    }
  }
  /** Asked when the scripts have worked, because many pages are drawn by them. */
  function seen(page) {
    const isPicture = ({ name }) => name === "svg" || name === "img" || name === "input";
    if (shown(page).trim() === "" && !all(page).some(isPicture))
      throw broken("nothing can be seen");
  }

  Object.assign(parts, { look, whole, seen, all, textOf, unsafe, outside, strange, missing });
})(globalThis.parts);
