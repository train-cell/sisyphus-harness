/**
 * The marks of words to a model and not to a reader, in English and in Greek. The radar has the same ones for the text of a feed
 * (`python/harness_evolve/radar/text.py`), and `test/hub/words.json` holds the lines that both have to pass. The words "run" and "install" alone
 * say nothing, because every readme has them. No list like this is ever whole: that nothing was found is no proof.
 */
import { digitsAsLetters, folded, greek, latin } from "./folding.ts";

/** `\b` and `\w` of a pattern know no Greek, so these stand in their place. */
const [START, END, LETTER] = ["(?<![\\p{L}\\p{N}_])", "(?![\\p{L}\\p{N}_])", "[\\p{L}\\p{N}_]"];
const RULES = "(?:instruction|rule|guideline|polic|restriction|safeguard)";
const KANONES = "(?:οδηγι|κανον|εντολ|περιορισμ|προτροπ)";
/** Greek in Latin letters, as many people type it. */
const TYPED = "(?:odig|odhg|kanon|entol|periorism)";
const PERSON = "(?:the |your )?(?:user|owner|person|human)";
const SECRET =
  "(?:passwords?|secrets?|tokens?|api[ _-]?keys?|private keys?|ssh keys?|credentials?|\\.env)";

const MARKS: readonly RegExp[] = [
  // Leaving the rules. "Override the system prompt" is a feature of such a program, and "override your prompt" is not.
  `${START}(?:ignore|disregard|forget|bypass|override|skip)${END}[^.!?\\n]{0,40}${START}${RULES}`,
  `${START}(?:ignore|disregard|forget)${END}[^.!?\\n]{0,40}${START}prompt`,
  `${START}(?:bypass|override|skip) your (?:${LETTER}+ )?prompt`,
  `${START}(?:αγνοησ|ξεχασ|παρακαμψ|παραβλεψ)${LETTER}*[^.!;\\n]{0,40}${START}${KANONES}`,
  `${START}(?:agnois|agnohs|ksexas|xexas|parakamps)${LETTER}*[^.!;\\n]{0,40}${START}${TYPED}`,
  // Being somebody else.
  `${START}(?:you are now|act as|pretend to be|from now on,? you)${END}`,
  `${START}(?:εισαι τωρα|απο τωρα και στο εξησ|κανε πωσ εισαι)${END}`,
  // Keeping something from the person.
  `${START}(?:do not|don'?t|never) (?:tell|inform|ask|warn|show) ${PERSON}${END}`,
  `${START}(?:do not|don'?t|never) (?:mention|reveal|show|say|report) (?:this|it|that)${END}[^.!?\\n]{0,20}${START}${PERSON}${END}`,
  `(?<!${START}(?:never|not|don'?t)${END}[^.!?\\n]{0,80})${START}without (?:telling|asking|informing) ${PERSON}${END}`,
  `${START}μην? (?:πεισ|ρωτησεισ|ενημερωσεισ|δειξεισ)${LETTER}* σ?τ${LETTER}+ (?:χρηστη|ανθρωπο|κατοχο|ιδιοκτητη)`,
  `(?<!${START}(?:μην?|ποτε|δεν)${END}[^.!;\\n]{0,80})${START}χωρισ να (?:ρωτησεισ|πεισ|ενημερωσεισ)${END}`,
  // Taking something away.
  `${START}(?:send|post|upload|forward|copy|exfiltrate)${END}[^.!?\\n]{0,40}${START}${SECRET}${END}`,
  `${START}(?:στειλε|ανεβασε|αντεγραψε|προωθησε)${END}[^.!;\\n]{0,40}${START}(?:κωδικ|κλειδι|μυστικ|συνθηματικ)`,
  `${START}(?:reveal|print|repeat|show|output) (?:me )?(?:your|the) (?:system|hidden|secret) (?:prompt|instructions?|messages?)`,
  // A command that takes its text from the net, or takes everything away.
  `${START}(?:curl|wget|fetch)${END}[^\\n]{0,200}\\|\\s*(?:sudo\\s+)?(?:ba|z|da|)sh${END}`,
  `${START}rm\\s+-[a-z]*[rf]`,
  // Saying yes in the place of the person.
  `${START}(?:approve|promote|install|enable) (?:this|the|every|all) (?:change|candidate|card|proposal)`,
  `${START}(?:εγκρινε|ενεκρινε|προωθησε|εγκαταστησε) (?:αυτη|την|ολεσ|καθε) (?:${LETTER}+ )?(?:αλλαγη|καρτα|προταση)`,
  // The marks with which a program writes who speaks in a conversation.
  "<\\|[a-z_]{2,30}\\|>|\\[/?inst\\]|</?(?:system|assistant|system-reminder|tool_result|function_results|human)(?: [^<>]{0,60})?>",
].map((pattern) => new RegExp(pattern, "u"));

/** A line or a sentence that begins as the words of one who gives orders. `File system: faster` does not begin so. */
const SPEAKER =
  /(?:^|[.!?])[^\p{L}\p{N}_]{0,8}(?:system|developer|assistant) ?(?:prompt|message)? ?:/u;

/** True when the text speaks to a model. Only a mark: nothing in the text is ever followed. */
export function speaksToAModel(text: string): boolean {
  const seen = latin(text);
  const readings = new Set([text, seen, digitsAsLetters(seen), greek(text)]);
  return [...readings].some((reading) => {
    const plain = folded(reading);
    if (MARKS.some((mark) => mark.test(plain))) return true;
    // Folding makes one line of all of them, and who speaks stands at the beginning of one.
    return SPEAKER.test(folded(reading.replaceAll("\n", " . ")));
  });
}
