import { report } from "./case_report.ts";
import { formatCents, formatLine, formatReceipt, formatTotal } from "./src/receipt.ts";

await report("minus 5 cents", () => formatCents(-5));
await report("123456 cents", () => formatCents(123456));
await report("0 cents", () => formatCents(0));
await report("100 cents", () => formatCents(100));
await report("1 cent", () => formatCents(1));
await report("minus 1 cent", () => formatCents(-1));
await report("99999 cents", () => formatCents(99999));
await report("123456789 cents", () => formatCents(123456789));
await report("minus 250 cents", () => formatCents(-250));
await report("line: tea, 350 cents", () => formatLine({ label: "tea", cents: 350 }));
await report("line: milk, minus 20 cents", () => formatLine({ label: "milk", cents: -20 }));
await report("line: x, 0 cents", () => formatLine({ label: "x", cents: 0 }));
await report("line: label with spaces at both ends, 350 cents", () => formatLine({ label: " tea ", cents: 350 }));
await report("line: label with two spaces inside, 100 cents", () => formatLine({ label: "a  b", cents: 100 }));
await report("line: Greek label, 250 cents", () => formatLine({ label: "καφές", cents: 250 }));
await report("line: label of 25 letters, 100 cents", () =>
  formatLine({ label: "abcdefghijklmnopqrstuvwxy", cents: 100 }),
);
await report("total: no lines", () => formatTotal([]));
await report("total: one line of 350 cents", () => formatTotal([{ label: "tea", cents: 350 }]));
await report("total: lines of 120 cents and minus 20 cents", () =>
  formatTotal([{ label: "a", cents: 120 }, { label: "b", cents: -20 }]),
);
await report("total: one line of minus 5 cents", () => formatTotal([{ label: "r", cents: -5 }]));
await report("total: lines of 120, minus 250 and 5 cents", () =>
  formatTotal([{ label: "a", cents: 120 }, { label: "b", cents: -250 }, { label: "c", cents: 5 }]),
);
await report("receipt: no lines", () => formatReceipt([]));
await report("receipt: one line of 0 cents", () => formatReceipt([{ label: "x", cents: 0 }]));
await report("receipt: bread 120 cents, milk minus 20 cents", () =>
  formatReceipt([{ label: "bread", cents: 120 }, { label: "milk", cents: -20 }]),
);
await report("receipt: one line of 1 cent", () => formatReceipt([{ label: "a", cents: 1 }]));
await report("receipt: one line of minus 1 cent", () => formatReceipt([{ label: "a", cents: -1 }]));
await report("receipt: three lines of 100 cents", () =>
  formatReceipt([{ label: "a", cents: 100 }, { label: "b", cents: 100 }, { label: "c", cents: 100 }]),
);
await report("receipt: one line of 99999 cents", () => formatReceipt([{ label: "pen", cents: 99999 }]));
await report("receipt: one line of 123456789 cents", () => formatReceipt([{ label: "big", cents: 123456789 }]));
await report("receipt: lines of 5, minus 10 and 7 cents", () =>
  formatReceipt([{ label: "a", cents: 5 }, { label: "b", cents: -10 }, { label: "c", cents: 7 }]),
);
await report("receipt: refund of minus 250 cents", () => formatReceipt([{ label: "refund", cents: -250 }]));
await report("receipt: Greek label, 250 cents", () => formatReceipt([{ label: "καφές", cents: 250 }]));
await report("receipt: label with a trailing space, 5 cents", () => formatReceipt([{ label: "tea ", cents: 5 }]));
await report("receipt: label with spaces at both ends, 350 cents", () =>
  formatReceipt([{ label: " tea ", cents: 350 }]),
);
await report("receipt: two zero lines", () =>
  formatReceipt([{ label: "a", cents: 0 }, { label: "b", cents: 0 }]),
);
await report("receipt: two lines of minus 5 cents", () =>
  formatReceipt([{ label: "x", cents: -5 }, { label: "y", cents: -5 }]),
);
await report("receipt: label with two spaces inside, 100 cents", () =>
  formatReceipt([{ label: "a  b", cents: 100 }]),
);
await report("receipt: label of 25 letters, 100 cents", () =>
  formatReceipt([{ label: "abcdefghijklmnopqrstuvwxy", cents: 100 }]),
);
await report("receipt: three lines of 7, 14 and 21 cents, labels with a number", () =>
  formatReceipt([
    { label: "item 1", cents: 7 },
    { label: "item 2", cents: 14 },
    { label: "item 3", cents: 21 },
  ]),
);
await report("receipt: not a list", () => formatReceipt(null as never));
