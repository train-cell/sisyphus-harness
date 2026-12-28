/**
 * The form of the last answer (plan H12): a program has asked for JSON that fits a schema. An answer that does not fit goes back to the model with
 * the reason, twice at most, and a run whose answer still does not fit has failed. The checks of the work are another matter: they run
 * when nothing more is asked about the form.
 */
export interface AnswerForm {
  /** Why this text does not fit, or null. It is said to the model and stands in the record, so it names places and repeats no value. */
  problemIn(answer: string): string | null;
}

export const ANSWER_FORM = "answer_form";
export const ANSWER_MISFIT = "answer_misfit";
export const MOST_FORM_ASKS = 2;
const MOST_LETTERS = 2_000;

export const formAskText = (problem: string): string =>
  `Your last answer does not have the form that was asked for:\n${problem.slice(0, MOST_LETTERS)}\nGive the whole answer again in that form, and nothing beside it.`;
