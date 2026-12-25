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

note(`started ${process.pid}`);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  note(`${request.op} ${request.id}`);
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
  const ok =
    request.op === "hear"
      ? { text: heard, language, seconds: 2, by: "stand-in", passed_over: [] }
      : { data: "", form: "ogg" };
  console.log(JSON.stringify({ id: request.id, ok }));
}
