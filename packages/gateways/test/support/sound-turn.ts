// Starts a turn with a sound in the temporary folder of the plugin and waits inside it, as a process killed in the middle of a turn does.
// The test kills this process and then starts the cache again: the next start has to remove what this one left.
import { SoundCache } from "../../src/whatsapp/voice.ts";

const home = process.env.APP_HOME;
if (home === undefined) throw new Error("APP_HOME is not set");
const cache = SoundCache.open(home);
void cache.turn(new Uint8Array([79, 103, 103, 83]), () => new Promise<never>(() => undefined));
console.log("in turn");
