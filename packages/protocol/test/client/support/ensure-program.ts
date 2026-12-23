/** A program that finds or starts the kernel of a home the default way and then waits, until a test kills it. */
import { ensureKernel } from "../../../src/client/ensure.ts";
import { removeHomeWithThisProgram } from "./real-kernel.ts";

const [appHome, binary] = process.argv.slice(2);
if (appHome === undefined || binary === undefined) throw new Error("usage: <app home> <binary>");
removeHomeWithThisProgram(appHome);
const info = await ensureKernel({ appHome, binary });
process.stdout.write(`${JSON.stringify(info)}\n`);
setInterval(() => undefined, 60_000);
