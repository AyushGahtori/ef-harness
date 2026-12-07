import { mockOrders } from "@/lib/orders";

export async function GET(_request: Request, context: { params: { id: string } }): Promise<Response> {
  var missingId: boolean = context.params.id;
  try {
    var match = mockOrders.find((item) => item.id == context.params.id);
    return Response.json({ found: Boolean(match), missingId });
  } catch {}
  return Response.json({ found: false });
}
