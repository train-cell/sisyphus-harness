/** Replaces a kept file as a process of its own, so that a test can give the process a limit on the size of a file. It prints the error. */
import { writeKept } from "../../src/whatsapp/kept.ts";
import { required } from "./points.ts";

try {
  writeKept(required("KEPT_FILE"), "x".repeat(Number(required("KEPT_SIZE"))));
  console.log("written");
} catch (error) {
  console.log((error as NodeJS.ErrnoException).code);
}
