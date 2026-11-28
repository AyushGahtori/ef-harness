import { Encrypter, armor, generateX25519Identity, identityToRecipient } from "age-encryption";

import type { SealedHiddenCheck } from "./types.js";

export interface AgeRecipientKeys {
  readonly publicKey: string;
  readonly identitySecret: string;
}

export async function generateAgeRecipientKeys(): Promise<AgeRecipientKeys> {
  const identitySecret = await generateX25519Identity();
  const publicKey = await identityToRecipient(identitySecret);
  return { publicKey, identitySecret };
}

export async function encryptAgePayload(recipient: string, plaintext: string): Promise<string> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const ciphertext = await encrypter.encrypt(plaintext);
  return armor.encode(ciphertext);
}

export class AgeSealedChecksEncryptor {
  constructor(private readonly recipientPublicKey: string) {}

  async encryptChecks(checks: readonly SealedHiddenCheck[]): Promise<string> {
    const body = JSON.stringify(
      checks.map((check) => ({
        id: check.id,
        featureId: check.featureId,
        requirementId: check.requirementId,
        contentJson: check.contentJson,
      })),
    );
    return encryptAgePayload(this.recipientPublicKey, body);
  }

  async encryptCheck(check: SealedHiddenCheck): Promise<string> {
    return this.encryptChecks([check]);
  }

  checksSealedPath(featureId: string): string {
    return `checks-sealed/${featureId}.age`;
  }
}
