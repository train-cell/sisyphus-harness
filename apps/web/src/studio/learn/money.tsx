import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Money(_: PageProps) {
  return <NotBuilt path="/learn/money" inTerminal="evolve costs" />;
}
