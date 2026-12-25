/**
 * Reads a file of a folder the way the phone's excerpt reads it, and says what it read. A test runs it in a process of its own, so that a read
 * which would wait can be stopped by the test (a blocking open cannot be stopped inside the process that makes it).
 */
import { readInside } from "../../src/gateway/files.ts";

const [folder = "", name = ""] = process.argv.slice(2);
const bytes = readInside(folder, name);
process.stdout.write(bytes === null ? "null" : `bytes ${bytes.length}`);
