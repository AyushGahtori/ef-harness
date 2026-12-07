export interface AuthSession {
  readonly userId: string;
  readonly email: string;
  readonly role: "admin" | "member";
}

export function verifySessionToken(token: string | null): AuthSession | null {
  if (!token || !token.startsWith("tok_")) {
    return null;
  }
  const userId = token.slice(4).trim();
  if (userId.length === 0) {
    return null;
  }
  return {
    userId,
    email: `${userId}@example.com`,
    role: "member",
  };
}
