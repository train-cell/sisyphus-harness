/** What the engine says about a report that is out of date (`python/harness_evolve/core/bundle.py`), in Greek. What is not known here stays as it is. */
const REASONS: readonly (readonly [RegExp, (...parts: readonly string[]) => string])[] = [
  [/^the gate has said something else since then$/u, () => "ο έλεγχος είπε κάτι άλλο από τότε"],
  [/^the gate has said \S+ about it$/u, () => "ο έλεγχος δεν δέχεται την αλλαγή"],
  [/^(\S+) was changed$/u, (file) => `άλλαξε το ${file}`],
  [
    /^the program has changed since then in (\d+) files(?:, also in (.+))?$/u,
    (files, own) =>
      `το πρόγραμμα άλλαξε από τότε σε ${files === "1" ? "1 αρχείο" : `${files} αρχεία`}${own === undefined ? "" : `, και στα ${own}`}`,
  ],
  [/^it has ended: rejected$/u, () => "είπες όχι στην αλλαγή"],
  [/^it has ended: rolled_back$/u, () => "πήρες πίσω την αλλαγή"],
  [/^it has ended: (\S+)$/u, (status) => `η αλλαγή έχει τελειώσει: ${status}`],
  [
    /^nobody has tried this change of the program here$/u,
    () => "κανείς δεν δοκίμασε αυτή την αλλαγή εδώ",
  ],
  [
    /^the commit (\S+) that it starts from is not in this repository any more$/u,
    (commit) => `το commit ${commit}, από όπου ξεκινά, δεν υπάρχει πια σε αυτό το αποθετήριο`,
  ],
  [
    /^(.+) is not what the change starts from$/u,
    (file) => `το ${file} δεν είναι αυτό από όπου ξεκινά η αλλαγή`,
  ],
  [/^there is no such bundle, or it is damaged$/u, () => "ο φάκελος λείπει ή έχει χαλάσει"],
];

export function whyInGreek(said: string): string {
  for (const [form, inGreek] of REASONS) {
    const found = form.exec(said);
    if (found !== null) return inGreek(...found.slice(1));
  }
  return said;
}
