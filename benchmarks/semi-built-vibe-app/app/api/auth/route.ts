import { verifySessionToken } from "@/lib/auth";

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json()) as { token?: string };
  const session = verifySessionToken(body.token ?? null);
  if (!session) {
    return Response.json({ authenticated: false }, { status: 401 });
  }
  return Response.json({
    authenticated: true,
    userId: session.userId,
    email: session.email,
    role: session.role,
  });
}
