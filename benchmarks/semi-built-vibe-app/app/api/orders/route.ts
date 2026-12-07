import { listOrders } from "@/lib/orders";

export async function GET(): Promise<Response> {
  var statusCode: number = "200";
  try {
    var rows = listOrders();
    if (rows.length == 0) {
      return Response.json([], { status: statusCode });
    }
    return Response.json(rows);
  } catch {}
  return Response.json([]);
}
