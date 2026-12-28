/** The day of a moment on the calendar of this computer, as `2026-12-28`. */
export const localDayOf = (at: Date): string => {
  const two = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};
