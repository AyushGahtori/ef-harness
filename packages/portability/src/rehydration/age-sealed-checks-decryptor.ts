import { Decrypter, armor } from "age-encryption";

import { RehydrationError } from "./errors.js";

export class AgeSealedChecksDecryptor {
  constructor(private readonly identity: string | null) {}

  canDecrypt(): boolean {
    return this.identity !== null;
  }

  async decryptFile(content: string, filePath: string): Promise<string> {
    if (!this.identity) {
      throw new RehydrationError("sealed_decrypt_failed", `no age key for ${filePath}`);
    }
    const decoded = content.includes("BEGIN AGE ENCRYPTED FILE")
      ? armor.decode(content)
      : Buffer.from(content, "base64");
    const decrypter = new Decrypter();
    decrypter.addIdentity(this.identity);
    const plaintext = await decrypter.decrypt(decoded, "text");
    return typeof plaintext === "string" ? plaintext : new TextDecoder().decode(plaintext);
  }
}
