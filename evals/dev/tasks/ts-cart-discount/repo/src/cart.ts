export interface Item {
  name: string;
  cents: number;
  quantity: number;
}

export function cartTotal(items: Item[], discountPercent: number): number {
  const subtotal = items.reduce((sum, item) => sum + item.cents * item.quantity, 0);
  const discount = Math.round((subtotal * discountPercent) / 100);
  return subtotal - discount;
}
