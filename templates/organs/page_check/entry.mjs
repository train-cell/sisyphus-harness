// Says whether a page that a model has written may be shown: it is whole, it is safe, and what looks as if it works does work. `play.mjs`
// reads and plays the page. This file checks what it is asked with and gives the answer.
import { play, refuse } from "./play.mjs";

const FIELDS = ["html", "strangers", "works"];
const LONGEST = 48 * 1024;
const MANY = 40;

const isText = (value) => typeof value === "string" && value.length <= LONGEST;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value, fields) => Object.keys(value).sort().join() === fields.join();

function pageOf(input) {
  if (!isObject(input) || !hasOnly(input, ["args", "tool"]) || input.tool !== "check_page")
    throw refuse("ERR_TOOL", "the one tool of this pack is check_page");
  const { args } = input;
  const isRight =
    isObject(args) &&
    hasOnly(args, FIELDS) &&
    isText(args.html) &&
    Array.isArray(args.strangers) &&
    args.strangers.length <= MANY &&
    args.strangers.every(isText) &&
    typeof args.works === "boolean";
  if (!isRight)
    throw refuse(
      "ERR_PAGE_INPUT",
      `a page needs html, strangers (at most ${MANY} texts) and works`,
    );
  // A single letter stands everywhere, and nobody can say who has written it.
  const strangers = args.strangers
    .map((one) => one.replace(/\r\n?/g, "\n").trim())
    .filter((one) => one.length > 1);
  return { html: args.html, strangers, works: args.works };
}

export async function run(input) {
  const { works, ...page } = pageOf(input);
  const { controls, reacting, dead } = await play(page);
  if (works && controls === 0)
    throw refuse("ERR_PAGE_STATIC", "the page promises to react and has no control");
  if (works && dead !== null)
    throw refuse(
      "ERR_PAGE_STATIC",
      `control ${dead} changes nothing in the page when somebody uses it; alert, confirm and prompt show nothing here`,
    );
  return { ok: true, controls, reacting };
}
