// Stands in for the Python program. What it does with a request stands in the request.
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
  const { id, text, as_ogg } = JSON.parse(line);
  if (text === "crash") process.exit(3);
  if (text === "hang") continue;
  if (text === "garbage") console.log("no json");
  else if (text === "null") console.log("null");
  else if (text === "nameless")
    console.log(
      JSON.stringify({
        id: null,
        error: { code: "ERR_VOICE_REQUEST", detail: "", text_el: "όχι", text_en: "no" },
      }),
    );
  else if (text.startsWith("slow")) {
    // Each one takes most of the time that one may take, so the third is late when all begin at once.
    await new Promise((resolve) => setTimeout(resolve, 1400));
    console.log(JSON.stringify({ id, ok: { data: "AQI=", form: "wav" } }));
  } else if (text === "deaf") {
    process.on("SIGTERM", () => undefined);
    setInterval(() => undefined, 1000);
    console.log(JSON.stringify({ id, ok: { data: "AQI=", form: "wav" } }));
  } else if (text === "empty") console.log(JSON.stringify({ id, ok: {} }));
  else if (text === "bare") console.log(JSON.stringify({ id, error: { code: 5 } }));
  else if (text === "other")
    console.log(
      JSON.stringify({
        id,
        ok: { data: "AQI=", form: "wav", passed_over: ["piper"], by: "system voice" },
      }),
    );
  else if (text === "stranger")
    console.log(
      `${JSON.stringify({ id: "x", ok: {} })}\n${JSON.stringify({ id, ok: { data: "AQI=", form: "wav" } })}`,
    );
  else
    console.log(
      JSON.stringify({
        id,
        ok: { data: Buffer.from(text).toString("base64"), form: as_ogg === false ? "wav" : "ogg" },
      }),
    );
}
