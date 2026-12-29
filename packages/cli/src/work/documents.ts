/** Who gives `read` the text of a document: the program `harness_documents` of this installation, when its Python is here. */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type DocumentReader, documentsBy, withDocumentCache } from "@harness/tools";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../../..");
const PYTHON = resolve(ROOT, ".venv/bin/python");

/** Undefined without Python: a document is then a file that is no text, as every other one. One reader is made for each run, so its memory of the texts is the run's. */
export const documents = (): DocumentReader | undefined =>
  existsSync(PYTHON)
    ? withDocumentCache(documentsBy([PYTHON, "-I", "-B", "-m", "harness_documents"]))
    : undefined;
