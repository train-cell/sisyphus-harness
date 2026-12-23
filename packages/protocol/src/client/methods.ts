/**
 * The method table of the client (decision 0002, "Method table"; plan Appendix B). Every method the kernel registers
 * has its parameter type, its answer type, who may call it, whether it changes something and whether it takes a
 * `command_id`. The parameters are checked before a request is sent and the answer is checked before it is returned.
 * A method that the kernel does not register answers -32601, and a method that is not in this table cannot be called.
 *
 * The table is split by namespace under ./table/. This file joins them; a name that two namespaces share would be
 * silently overwritten, so the count of the joined table is checked against the namespace totals in the tests.
 */
import type { KernelMethods } from "./table/kernel.ts";
import { kernelSpecs } from "./table/kernel.ts";
import type { LedgerMethods } from "./table/ledger.ts";
import { ledgerSpecs } from "./table/ledger.ts";
import type { RecordMethods } from "./table/records.ts";
import { recordSpecs } from "./table/records.ts";
import type { RunMethods } from "./table/run.ts";
import { runSpecs } from "./table/run.ts";
import type { Spec } from "./table/shape.ts";
import type { StoreMethods } from "./table/store.ts";
import { storeSpecs } from "./table/store.ts";

/** Every method the client knows, with its parameters and its answer. */
export interface MethodTable
  extends KernelMethods,
    RunMethods,
    StoreMethods,
    LedgerMethods,
    RecordMethods {}

export type MethodName = keyof MethodTable;
export type MethodParams = { readonly [M in MethodName]: MethodTable[M]["params"] };
export type MethodResults = { readonly [M in MethodName]: MethodTable[M]["result"] };
export type ParamsOf<M extends MethodName> = MethodTable[M]["params"];
export type ResultOf<M extends MethodName> = MethodTable[M]["result"];

export type MethodSpec<M extends MethodName> = Spec<ParamsOf<M>, ResultOf<M>>;

export const METHODS: { readonly [M in MethodName]: MethodSpec<M> } = {
  ...kernelSpecs,
  ...runSpecs,
  ...storeSpecs,
  ...ledgerSpecs,
  ...recordSpecs,
};

export function isMethod(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}
