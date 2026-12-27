/** The folders that the tools hold open while they work in them (`heldFolders` of the runtime), with the error of the tools. */
import { type HeldFolder, heldFolders } from "@harness/runtime";
import { moved } from "./place.ts";

export type { HeldFolder };
export const { holdFolder, holdInside } = heldFolders(moved);
