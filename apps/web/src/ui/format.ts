/** Numbers and times in the language of the page. */
import { type Language, useLayout } from "./layout.ts";

export interface Format {
  /** `2 min 05 s`. */
  readonly duration: (ms: number) => string;
  /** `12,400`, and shorter where it is only an amount: `12k`. */
  readonly number: (n: number) => string;
  readonly short: (n: number) => string;
  /** A share from 0 to 1: `37%`. */
  readonly percent: (share: number) => string;
  readonly bytes: (n: number) => string;
  /** For the memory and the disk of a computer: `128 GB`. */
  readonly gigabytes: (n: number) => string;
  /** The size of a model in memory: `4.7 GB`, or `312 MB` for a small one. */
  readonly modelSize: (n: number) => string;
  readonly money: (usd: number) => string;
  /** Day and time. */
  readonly time: (utc: string) => string;
  /** The day alone, where a sentence goes on after it. */
  readonly day: (utc: string) => string;
}

function formatFor(language: Language): Format {
  const locale = language === "el" ? "el-GR" : "en-GB";
  const units = language === "el" ? ["δ.", "λ.", "ώ.", "ημ."] : ["s", "min", "h", "d"];
  const [second = "", minute = "", hour = "", day = ""] = units;
  const number = new Intl.NumberFormat(locale);
  const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  const part = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const tenth = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return {
    duration(ms) {
      const seconds = Math.max(0, ms) / 1_000;
      if (seconds < 10) return `${tenth.format(seconds)} ${second}`;
      const whole = Math.floor(seconds);
      if (whole < 60) return `${whole} ${second}`;
      if (whole < 3_600) return `${Math.floor(whole / 60)} ${minute} ${whole % 60} ${second}`;
      if (whole < 86_400)
        return `${Math.floor(whole / 3_600)} ${hour} ${Math.floor((whole % 3_600) / 60)} ${minute}`;
      return `${Math.floor(whole / 86_400)} ${day} ${Math.floor((whole % 86_400) / 3_600)} ${hour}`;
    },
    number: (n) => number.format(n),
    percent: (share) => part.format(share),
    short: (n) => compact.format(n).toLowerCase(),
    bytes: (n) =>
      n < 1_024
        ? `${number.format(n)} B`
        : n < 1 << 20
          ? `${tenth.format(n / 1_024)} KiB`
          : `${tenth.format(n / (1 << 20))} MiB`,
    gigabytes: (n) => `${number.format(Math.round(n / (1 << 30)))} GB`,
    modelSize: (n) =>
      n >= 1 << 30
        ? `${tenth.format(n / (1 << 30))} GB`
        : `${number.format(Math.round(n / (1 << 20)))} MB`,
    money: (usd) => `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`,
    time: (utc) => when.format(new Date(utc)),
    day: (utc) => date.format(new Date(utc)),
  };
}

const FORMATS: Readonly<Record<Language, Format>> = {
  en: formatFor("en"),
  el: formatFor("el"),
};
export const useFormat = (): Format => FORMATS[useLayout(({ language }) => language)];
