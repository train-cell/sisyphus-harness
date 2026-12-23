import { report } from "./case_report.ts";
import { cartTotal } from "./src/cart.ts";

await report("two 350 cent teas, 10 percent", () => cartTotal([{ name: "tea", cents: 350, quantity: 2 }], 10));
await report("one cent, 50 percent", () => cartTotal([{ name: "a", cents: 1, quantity: 1 }], 50));
await report("five cents, 10 percent", () => cartTotal([{ name: "b", cents: 5, quantity: 1 }], 10));
await report("five cents, 30 percent", () => cartTotal([{ name: "c", cents: 5, quantity: 1 }], 30));
await report("999 cents, 10 percent", () => cartTotal([{ name: "gum", cents: 999, quantity: 1 }], 10));
await report("one cent, 10 percent", () => cartTotal([{ name: "d", cents: 1, quantity: 1 }], 10));
await report("one cent, 0 percent", () => cartTotal([{ name: "d", cents: 1, quantity: 1 }], 0));
await report("two lines of one cent, 50 percent", () =>
  cartTotal([{ name: "e", cents: 1, quantity: 1 }, { name: "f", cents: 1, quantity: 1 }], 50),
);
await report("105 cents, 12.5 percent", () => cartTotal([{ name: "g", cents: 105, quantity: 1 }], 12.5));
await report("two 350 cent teas, 0 percent", () => cartTotal([{ name: "tea", cents: 350, quantity: 2 }], 0));
await report("1000 cents, -10 percent", () => cartTotal([{ name: "pen", cents: 250, quantity: 4 }], -10));
await report("1000 cents, 100 percent", () => cartTotal([{ name: "pen", cents: 250, quantity: 4 }], 100));
await report("1000 cents, 101 percent", () => cartTotal([{ name: "pen", cents: 250, quantity: 4 }], 101));
await report("1000 cents, 120 percent", () => cartTotal([{ name: "pen", cents: 250, quantity: 4 }], 120));
await report("1000 cents, 150 percent", () => cartTotal([{ name: "pen", cents: 250, quantity: 4 }], 150));
await report("empty cart, 20 percent", () => cartTotal([], 20));
await report("empty cart, 150 percent", () => cartTotal([], 150));
await report("one 250 cent pen with quantity 0, 10 percent", () =>
  cartTotal([{ name: "x", cents: 250, quantity: 0 }], 10),
);
await report("three lines of 100 cents twice and 50 cents three times, 10 percent", () =>
  cartTotal([{ name: "a", cents: 100, quantity: 2 }, { name: "b", cents: 50, quantity: 3 }], 10),
);
await report("100000000 cents, quantity 3, 100 percent", () =>
  cartTotal([{ name: "car", cents: 100000000, quantity: 3 }], 100),
);
await report("100000000 cents, quantity 3, -5 percent", () =>
  cartTotal([{ name: "car", cents: 100000000, quantity: 3 }], -5),
);
await report("105 cents of one line, 12.5 percent, then 0 percent", () => [
  cartTotal([{ name: "g", cents: 105, quantity: 1 }], 12.5),
  cartTotal([{ name: "g", cents: 105, quantity: 1 }], 0),
]);
await report("same two teas: 150 percent, then 10 percent", () => {
  const cart = [{ name: "tea", cents: 350, quantity: 2 }];
  return [cartTotal(cart, 150), cartTotal(cart, 10)];
});
