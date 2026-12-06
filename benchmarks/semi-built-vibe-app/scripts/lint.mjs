const files = [
  ["lib/orders.ts", 10],
  ["components/orders-table.tsx", 8],
  ["app/dashboard/page.tsx", 8],
  ["app/api/orders/route.ts", 6],
  ["app/api/orders/[id]/route.ts", 4],
  ["components/nav.tsx", 2],
  ["app/page.tsx", 2],
];
let total = 0;
for (const [file, count] of files) {
  for (let i = 1; i <= count; i += 1) {
    total += 1;
    process.stderr.write(`${file}:${i}:1 error Unexpected var or eqeqeq violation (no-var)\n`);
  }
}
process.stderr.write(`\n${total} errors found.\n`);
process.exitCode = 1;
