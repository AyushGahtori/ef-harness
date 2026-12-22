/** The files of a chat message, as `chat.send` takes them. The host drops nothing: what cannot be sent is named. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface MessageFile {
  readonly fileName: string;
  readonly mimeType: string;
  readonly base64Data: string;
}

export interface MessageFiles {
  readonly files: readonly MessageFile[];
  /** Plain lines about files that could not be sent. */
  readonly skipped: readonly string[];
}

/** One message to the backend is at most 4 MB; the files of it share this much. */
const MAX_BASE64 = 3_000_000;
const MAX_FILES = 10;

interface FilePart {
  readonly type?: string;
  readonly data?: unknown;
  readonly url?: unknown;
  readonly mediaType?: unknown;
  readonly filename?: unknown;
}

function base64Of(data: unknown): string | null {
  if (data instanceof Uint8Array) return Buffer.from(data).toString("base64");
  const address = data instanceof URL ? data.href : typeof data === "string" ? data : null;
  if (address === null || address.length === 0) return null;
  if (address.startsWith("data:")) {
    const comma = address.indexOf(",");
    if (comma < 0) return null;
    const body = address.slice(comma + 1);
    return address.slice(0, comma).endsWith(";base64") ? body : Buffer.from(decodeURIComponent(body), "utf8").toString("base64");
  }
  // A file of the owner's own, which they attached. Nothing is fetched from the network.
  if (address.startsWith("file:")) {
    const file = fileURLToPath(address);
    return fs.statSync(file).size * 1.4 > MAX_BASE64 ? "x".repeat(MAX_BASE64 + 1) : fs.readFileSync(file).toString("base64");
  }
  return /^[A-Za-z0-9+/\s]+={0,2}$/.test(address) ? address : null;
}

export function messageFiles(parts: readonly FilePart[]): MessageFiles {
  const files: MessageFile[] = [];
  const skipped: string[] = [];
  let used = 0;
  for (const part of parts) {
    if (part.type !== "file") continue;
    const source = part.data ?? part.url;
    const mimeType = typeof part.mediaType === "string" && part.mediaType.length > 0 ? part.mediaType : "application/octet-stream";
    const fromUrl = typeof source === "string" && source.startsWith("file:") ? path.basename(fileURLToPath(source)) : "";
    const fileName = typeof part.filename === "string" && part.filename.length > 0 ? path.basename(part.filename) : fromUrl || "attachment";
    let base64Data: string | null = null;
    try {
      base64Data = base64Of(source);
    } catch {
      base64Data = null;
    }
    if (base64Data === null || base64Data.length === 0) skipped.push(`${fileName} could not be read.`);
    else if (files.length >= MAX_FILES || used + base64Data.length > MAX_BASE64) skipped.push(`${fileName} is too large to send (about 2 MB of files fit in one message).`);
    else {
      used += base64Data.length;
      files.push({ fileName, mimeType, base64Data });
    }
  }
  return { files, skipped };
}
