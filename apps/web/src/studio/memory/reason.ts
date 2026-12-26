/**
 * Why a hit ranked, in Greek. The program gives the reason in English: the words part (one of five forms), and, when the meaning was
 * searched too, `alike in meaning (0.42)`, the two joined by ` and `. Each form has its Greek; a reason of another form is shown as it came.
 */
export function reasonInGreek(reason: string): string {
  const meaning = /^alike in meaning \((\d+\.\d+)\)$/.exec(reason);
  if (meaning?.[1] !== undefined) return `μοιάζει στο νόημα (${meaning[1].replace(".", ",")})`;
  // The words part and the meaning part, joined as the program joins them: each part is read on its own.
  const both = /^(.*) and (alike in meaning \(\d+\.\d+\))$/.exec(reason);
  if (both?.[1] !== undefined && both[2] !== undefined)
    return `${reasonInGreek(both[1])} και ${reasonInGreek(both[2])}`;
  if (reason === "it was named") return "ζητήθηκε με το όνομά της";
  if (reason === "the words as they were typed") return "οι λέξεις όπως γράφτηκαν";
  if (reason === "the words, with other accents or signs between them")
    return "οι λέξεις, με άλλους τόνους ή σημεία ανάμεσά τους";
  const forms = /^other forms of the words: (.*)$/.exec(reason);
  if (forms?.[1] !== undefined) return `άλλες μορφές των λέξεων: ${forms[1]}`;
  const some = /^(\d+) of the (\d+) words$/.exec(reason);
  if (some?.[1] !== undefined && some[2] !== undefined)
    return `${some[1]} από τις ${some[2]} λέξεις`;
  return reason;
}
