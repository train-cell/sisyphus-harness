// stands in: the local speech program that the owner installs (python/harness_voice). It needs a model the owner downloads, and it is not
// in this repository. It answers the same JSON lines, with what the test puts in its environment: the words it hears, or a hang, or an error.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.STAND_IN_MODE ?? "hear";
const heard = process.env.STAND_IN_TEXT ?? "";
const language = process.env.STAND_IN_LANGUAGE ?? "en";
const mark = process.env.STAND_IN_MARK ?? "";
// The test reads this file to learn the process id and the requests that came in.
const note = (line) => {
  if (mark !== "") appendFileSync(mark, `${line}\n`);
};

/** So many seconds of nothing, with 8,000 samples of 16 bits a second. */
function silence(seconds) {
  const bytes = Buffer.alloc(44 + 16_000 * seconds);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8_000, 24);
  bytes.writeUInt32LE(16_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

note(`started ${process.pid}`);
// One with a large model in its memory does not leave at once when nobody asks any more: it goes when it is told to.
if (process.env.STAND_IN_STAYS === "1") setInterval(() => undefined, 1_000);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  note(`${request.op} ${request.id}`);
  if (request.op === "status") {
    const hearing = [{ name: "stand-in", missing: "", license: "", is_checked: false }];
    console.log(
      JSON.stringify({ id: request.id, ok: { hearing, speech: [], ffmpeg: false, wall: "" } }),
    );
    continue;
  }
  if (mode === "hang") continue;
  if (mode === "fail") {
    console.log(
      JSON.stringify({
        id: request.id,
        error: {
          code: "ERR_VOICE_FAILED",
          detail: "the stand-in fails on purpose",
          text_el: "Η φωνή απέτυχε.",
          text_en: "The voice failed.",
        },
      }),
    );
    continue;
  }
  if (request.op === "say" && process.env.STAND_IN_SAY === "fail") {
    console.log(
      JSON.stringify({
        id: request.id,
        error: {
          code: "ERR_VOICE_FAILED",
          detail: "the stand-in fails to speak on purpose",
          text_el: "Η φωνή απέτυχε.",
          text_en: "The voice failed.",
        },
      }),
    );
    continue;
  }
  // A real sound for a page that plays it: silence, as a WAV file. The Ogg that it gives is none, as for a browser that reads no Ogg.
  if (request.op === "say" && process.env.STAND_IN_SAY === "silence") {
    const isWav = request.as_ogg === false;
    const data = (
      isWav ? silence(Number(process.env.STAND_IN_SECONDS ?? 1)) : Buffer.from("no ogg")
    ).toString("base64");
    console.log(JSON.stringify({ id: request.id, ok: { data, form: isWav ? "wav" : "ogg" } }));
    continue;
  }
  // The sound of a say is the words it was given, so that a test can read them back from the bytes that arrived.
  const ok =
    request.op === "hear"
      ? { text: heard, language, seconds: 2, by: "stand-in", passed_over: [] }
      : {
          data: Buffer.from(`sound:${request.text}`).toString("base64"),
          form: request.as_ogg === false ? "wav" : "ogg",
        };
  console.log(JSON.stringify({ id: request.id, ok }));
}
