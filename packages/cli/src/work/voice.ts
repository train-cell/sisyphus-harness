/**
 * What the voice program says it has: its `status` operation (docs/guides/VOICE.md, "For programs"). Which engines are there and which are
 * not, for each language what speaks it, whether ffmpeg is there, and the sandbox. Asking starts no engine and gives no sound; the answer
 * is read and the program ends. Nothing here changes a setting.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The root of the repository, as the memory program finds it: the virtual environment of the project is there. */
const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");
const PYTHON = resolve(ROOT, ".venv/bin/python");
const WAIT_MS = 20_000;

/** A hearing engine: `missing` is empty when it is there. */
export interface VoiceHearingNow {
  readonly name: string;
  readonly missing: string;
  readonly license: string;
  readonly is_checked: boolean;
}

/** A speaking engine: for each language, empty when it speaks it, and the sentence of what is missing when it does not. */
export interface VoiceSpeechNow {
  readonly name: string;
  readonly el: string;
  readonly en: string;
  readonly license: string;
  readonly is_checked: boolean;
}

export interface VoiceStatusNow {
  readonly hearing: readonly VoiceHearingNow[];
  readonly speech: readonly VoiceSpeechNow[];
  readonly ffmpeg: boolean;
  readonly wall: string;
}

/** The program refused, or could not be asked. `el` and `en` are for the person; `detail` is for a log and has no words of the person. */
export class VoiceStatusError extends Error {
  readonly code: string;
  readonly el: string;
  readonly en: string;

  constructor(code: string, detail: string, el: string, en: string) {
    super(detail);
    this.name = "VoiceStatusError";
    this.code = code;
    this.el = el;
    this.en = en;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isFlag = (value: unknown): value is boolean => typeof value === "boolean";

/** The answer of the program, read as this shape or refused: a wrong form is never shown as an empty list. */
export function voiceStatusOf(answer: unknown): VoiceStatusNow {
  if (!isObject(answer)) throw new Error("the status has another form");
  const { hearing, speech, ffmpeg, wall } = answer;
  const hearingOk =
    Array.isArray(hearing) &&
    hearing.every(
      (one) =>
        isObject(one) &&
        isText(one.name) &&
        isText(one.missing) &&
        isText(one.license) &&
        isFlag(one.is_checked),
    );
  const speechOk =
    Array.isArray(speech) &&
    speech.every(
      (one) =>
        isObject(one) &&
        isText(one.name) &&
        isText(one.el) &&
        isText(one.en) &&
        isText(one.license) &&
        isFlag(one.is_checked),
    );
  if (!hearingOk || !speechOk || !isFlag(ffmpeg) || !isText(wall))
    throw new Error("the status has another form");
  return {
    hearing: hearing as VoiceHearingNow[],
    speech: speech as VoiceSpeechNow[],
    ffmpeg,
    wall,
  };
}

/** Asks the program for its status in the home of the person. Its settings are read there, and nothing else is touched. */
export async function voiceStatusAsked(appHome: string): Promise<VoiceStatusNow> {
  const answer = await askOnce(appHome, { id: "1", op: "status" });
  return voiceStatusOf(answer);
}

/** Whether the virtual environment of the project has the program: without it nothing is asked. */
export function voiceProgramThere(): boolean {
  return existsSync(PYTHON);
}

function askOnce(appHome: string, request: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolveAnswer, reject) => {
    const child = spawn(PYTHON, ["-m", "harness_voice", "--app-home", appHome], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "en_US.UTF-8" },
    });
    let text = "";
    let isDone = false;
    const finish = (run: () => void): void => {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      run();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() =>
        reject(
          new VoiceStatusError(
            "ERR_VOICE_FAILED",
            "the program did not answer in time",
            "Η φωνή δεν απάντησε. Δοκίμασε ξανά.",
            "The voice did not answer in time.",
          ),
        ),
      );
    }, WAIT_MS);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end < 0) return;
      const line = text.slice(0, end);
      finish(() => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          reject(new Error("the answer of the program is no JSON"));
          return;
        }
        if (!isObject(parsed))
          return reject(new Error("the answer of the program has another form"));
        if (isObject(parsed.ok)) return resolveAnswer(parsed.ok);
        const error = isObject(parsed.error) ? parsed.error : {};
        const { code, detail, text_el, text_en } = error;
        reject(
          isText(code) && isText(detail) && isText(text_el) && isText(text_en)
            ? new VoiceStatusError(code, detail, text_el, text_en)
            : new Error("the answer of the program has another form"),
        );
      });
    });
    child.once("error", () =>
      finish(() =>
        reject(
          new VoiceStatusError(
            "ERR_VOICE_FAILED",
            "the program does not start",
            "Η φωνή δεν ξεκινά.",
            "The voice does not start.",
          ),
        ),
      ),
    );
    child.once("exit", () =>
      finish(() =>
        reject(
          new VoiceStatusError(
            "ERR_VOICE_FAILED",
            "the program ended without an answer",
            "Η φωνή δεν απάντησε.",
            "The voice did not answer.",
          ),
        ),
      ),
    );
    // One request, then the end of the input: the program answers and ends by itself.
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}
