// stands in: the program that records the microphone (ffmpeg, arecord). It gives the samples that the test names, as fast as they are read, so no
// test waits for a clock, and none ever opens the microphone of a person. Words: `tone:2`, `silence:15`, `end` (it leaves by itself), `fail`.
import { appendFileSync } from "node:fs";

const RATE = 16_000;
const [mark, ...parts] = process.argv.slice(2);
const note = (line) => appendFileSync(mark, `${line}\n`);
note(`started ${process.pid}`);
process.once("SIGTERM", () => {
  note("ended by the program");
  process.exit(0);
});
const write = (bytes) =>
  new Promise((done) =>
    process.stdout.write(bytes) ? done() : process.stdout.once("drain", done),
  );

for (const part of parts) {
  const [kind, seconds = "0"] = part.split(":");
  if (kind === "end") process.exit(0);
  if (kind === "fail") {
    process.stderr.write("[in] \u001b[31mInput/output error\n");
    process.exit(251);
  }
  const bytes = Buffer.alloc(Math.round(RATE * Number(seconds)) * 2);
  if (kind === "tone")
    for (let at = 0; at < bytes.length / 2; at += 1)
      bytes.writeInt16LE(Math.round(4_000 * Math.sin(at / 8)), at * 2);
  await write(bytes);
}
// A microphone never ends by itself.
setInterval(() => undefined, 1_000);
