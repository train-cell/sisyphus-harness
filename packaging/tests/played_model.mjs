// stands in: a model server on this computer, as a person has one (Ollama, llama.cpp, LM Studio). It speaks the real protocol over real
// HTTP on 127.0.0.1 and says what the file of the test holds. It is the replay server of the harness's own test kit.
// Called as: node played_model.mjs CASSETTE.json, and it ends when its input is closed.
import { readFileSync, writeFileSync } from "node:fs";
import { parseCassette, startReplayServer } from "../../packages/testkit/src/index.ts";

const cassette = parseCassette(JSON.parse(readFileSync(process.argv[2], "utf8")));
const server = await startReplayServer(cassette, { sleep: async () => undefined });
process.stdout.write(`${server.url}\n`);
process.stdin.resume();
process.stdin.on("end", async () => {
  const asked = server.player.requests.map((one) => one.request.messages.map(({ role, text }) => ({ role, text })));
  writeFileSync(`${process.argv[2]}.asked`, JSON.stringify(asked));
  await server.close();
  process.exit(0);
});
