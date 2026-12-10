import { AcpRpcError, OpenCodeAdapterError } from "./errors.js";

export const PROVIDER_UNREACHABLE = "provider_unreachable";
export const PROVIDER_ERROR = "provider_error";

/**
 * Turns a failed `session/prompt` into a typed adapter error, or returns null when the failure is
 * not a model-provider failure (the caller then rethrows the original error).
 *
 * The binary reports a provider failure in two ways:
 * - `provider.transport` (JSON-RPC `data.errorName`): the endpoint could not be reached. The
 *   binary's message names the host ("Can't reach <host>. Check the network connection.").
 * - "Authentication required: provider authentication required" (code -32000): the binary maps
 *   every provider auth failure to this reply. It does not say whether the endpoint was reachable,
 *   so an unreachable endpoint and a rejected key look the same here. The detail is kept in the
 *   message so the user can see which one the binary reported.
 * - any other `provider.*` errorName: a provider failure that is not a connection failure.
 */
export function providerFailure(error: unknown, provider: string): OpenCodeAdapterError | null {
  if (!(error instanceof AcpRpcError)) return null;
  const errorName = typeof error.data?.errorName === "string" ? error.data.errorName : undefined;
  if (errorName === "provider.transport") {
    return new OpenCodeAdapterError(PROVIDER_UNREACHABLE, `model provider unreachable: ${provider} (${error.message})`);
  }
  if (error.rpcCode === -32000 && /authentication required/i.test(error.message)) {
    return new OpenCodeAdapterError(
      PROVIDER_UNREACHABLE,
      `model provider unreachable: ${provider} (the binary reported "${error.message}"; an unreachable endpoint and a rejected key look the same to the binary)`,
    );
  }
  if (errorName !== undefined && errorName.startsWith("provider.")) {
    return new OpenCodeAdapterError(PROVIDER_ERROR, `model provider failed: ${provider} (${errorName}: ${error.message})`);
  }
  return null;
}
