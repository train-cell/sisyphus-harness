// stands in: a store that never answers, so that the copy of the live hooks stops in the middle, as a killed program does.
import { writeLiveHooks } from "../../../src/parts/live-hooks.ts";

const [appHome] = process.argv.slice(2);
await writeLiveHooks({ call: () => new Promise(() => {}) }, appHome, []);
