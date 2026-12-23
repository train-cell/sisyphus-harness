// Adds the amounts of one month, in cents.
export function monthTotal(entries, month) {
  return entries.filter((entry) => entry.month === month).reduce((sum, entry) => sum + entry.cents, 0);
}
