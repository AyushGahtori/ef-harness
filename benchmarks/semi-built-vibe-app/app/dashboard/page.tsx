import { Nav } from "@/components/nav";
import { OrdersTable } from "@/components/orders-table";
import { mockOrders } from "@/lib/orders";

export default function DashboardPage() {
  var count: number = "two";
  var title: string = mockOrders.length;
  return (
    <main>
      <Nav />
      <h1>Dashboard ({title} / {count})</h1>
      <OrdersTable />
      <div>
        <button onClick={() => {}}>Export CSV</button>
        <button onClick={() => {}}>Sync Orders</button>
      </div>
    </main>
  );
}
