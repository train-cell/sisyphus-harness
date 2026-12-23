// Stands in for the Python program. What it does with a request stands in the request.
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
  const { id, text } = JSON.parse(line);
  if (text === "crash") process.exit(3);
  if (text === "hang") continue;
  if (text === "garbage") console.log("no json");
  else if (text === "empty") console.log(JSON.stringify({ id, ok: {} }));
  else if (text === "bare") console.log(JSON.stringify({ id, error: { code: 5 } }));
  else if (text === "stranger")
    console.log(
      `${JSON.stringify({ id: "x", ok: {} })}\n${JSON.stringify({ id, ok: { data: "AQI=", form: "wav" } })}`,
    );
  else
    console.log(
      JSON.stringify({ id, ok: { data: Buffer.from(text).toString("base64"), form: "ogg" } }),
    );
}
