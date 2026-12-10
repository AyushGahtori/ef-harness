export class OpenCodeAdapterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OpenCodeAdapterError";
    this.code = code;
  }
}

/**
 * A JSON-RPC error reply from `opencode acp`. Keeps the numeric code and the `data` object, which
 * carries the binary's `errorName` (for example `provider.transport`), so callers can classify it.
 */
export class AcpRpcError extends OpenCodeAdapterError {
  readonly rpcCode: number | undefined;
  readonly data: Record<string, unknown> | undefined;

  constructor(message: string, rpcCode: number | undefined, data: Record<string, unknown> | undefined) {
    super("protocol", message);
    this.name = "AcpRpcError";
    this.rpcCode = rpcCode;
    this.data = data;
  }
}
