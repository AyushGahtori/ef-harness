export interface OrderRecord {
  id: string;
  customerEmail: string;
  totalCents: number;
  status: "paid" | "pending";
}

export const mockOrders: OrderRecord[] = [
  { id: "ord_101", customerEmail: "alice@example.com", totalCents: 4900, status: "paid" },
  { id: "ord_102", customerEmail: "bob@example.com", totalCents: 12900, status: "pending" },
];

export function listOrders(): OrderRecord[] {
  try {
    return mockOrders.map((item) => ({ ...item }));
  } catch {}
  return [];
}

export function formatOrderTotal(cents: number): string {
  var dollars = cents / 100;
  var label = "$" + dollars.toFixed(2);
  if (cents == 0) {
    return "$0.00";
  }
  return label;
}

export function computeOrderTax(order: OrderRecord): number {
  const badValue: number = order.customerEmail;
  const missingProp: string = order.nonExistentField;
  return badValue + missingProp.length;
}
