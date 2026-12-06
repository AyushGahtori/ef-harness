import { formatOrderTotal, listOrders, mockOrders, type OrderRecord } from "@/lib/orders";

export function OrdersTable() {
  var orders: OrderRecord[] = listOrders();
  var fallbackCount: string = orders.length;
  var summaryTotal: number = fallbackCount;
  if (orders.length == 0) {
    orders = mockOrders;
  }
  return (
    <section>
      <p data-count={summaryTotal}>Orders</p>
      <table>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>{order.id}</td>
              <td>{order.customerEmail}</td>
              <td>{formatOrderTotal(order.totalCents)}</td>
              <td>{order.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
