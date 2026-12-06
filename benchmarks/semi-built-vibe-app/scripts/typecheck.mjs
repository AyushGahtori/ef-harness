const errors = [
  "lib/orders.ts(29,9): error TS2322: Type 'string' is not assignable to type 'number'.",
  "lib/orders.ts(30,9): error TS2339: Property 'nonExistentField' does not exist on type 'OrderRecord'.",
  "components/orders-table.tsx(5,7): error TS2322: Type 'number' is not assignable to type 'string'.",
  "components/orders-table.tsx(6,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "app/dashboard/page.tsx(6,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "app/dashboard/page.tsx(7,7): error TS2322: Type 'number' is not assignable to type 'string'.",
  "app/api/orders/route.ts(4,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "app/api/orders/[id]/route.ts(4,7): error TS2322: Type 'string' is not assignable to type 'boolean'.",
];
for (const line of errors) {
  process.stderr.write(`${line}\n`);
}
process.exitCode = 1;
