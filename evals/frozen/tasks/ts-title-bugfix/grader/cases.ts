import { report } from "./case_report.ts";
import { titleCase } from "./src/title.ts";

await report("hELLO wORLD", () => titleCase("hELLO wORLD"));
await report("a  b", () => titleCase("a  b"));
await report("space, a, space", () => titleCase(" a "));
await report("three spaces", () => titleCase("   "));
await report("empty text", () => titleCase(""));
await report("sTRAWBERRY jAM", () => titleCase("sTRAWBERRY jAM"));
await report("well-known twenty-one", () => titleCase("well-known twenty-one"));
await report("it's JACK'S-BOX", () => titleCase("it's JACK'S-BOX"));
await report("a", () => titleCase("a"));
await report("A", () => titleCase("A"));
await report("x y z", () => titleCase("x y z"));
await report("2ND PLACE", () => titleCase("2ND PLACE"));
await report("3D-PRINT", () => titleCase("3D-PRINT"));
await report("ΕΛΛΆΔΑ", () => titleCase("ΕΛΛΆΔΑ"));
await report("άλλος κόσμος", () => titleCase("άλλος κόσμος"));
await report("ΚΌΣΜΟΣ", () => titleCase("ΚΌΣΜΟΣ"));
await report("ΝΑΎΠΛΙΟ ΑΘΉΝΑ", () => titleCase("ΝΑΎΠΛΙΟ ΑΘΉΝΑ"));
await report("it's ΑΛΦΑ beta", () => titleCase("it's ΑΛΦΑ beta"));
await report("élan VITAL", () => titleCase("élan VITAL"));
await report("ÉCOLE de MUSIQUE", () => titleCase("ÉCOLE de MUSIQUE"));
await report("𐐨bc", () => titleCase("𐐨bc"));
await report("𐐀BC", () => titleCase("𐐀BC"));
await report("one two three", () => titleCase("one two three"));
await report("tHE end", () => titleCase("tHE end"));
await report("a-b c", () => titleCase("a-b c"));
await report("a tab between two letters", () => titleCase("a\tb"));
await report("a line break between two letters", () => titleCase("a\nb"));
await report("hELLO, then a b, then hELLO again", () => [
  titleCase("hELLO"),
  titleCase("a b"),
  titleCase("hELLO"),
]);
