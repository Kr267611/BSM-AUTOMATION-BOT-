/** Makes keys unreadable in the database. Only the server's CONNECTIONS_KEY opens them. */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export type Keys = Record<string, string>;
export interface Lock {
  /** `bound`: what the keys belong to. They open only with the same text, so they cannot be moved to another site in the database. */
  close(keys: Keys, bound: string): string;
  open(locked: string, bound: string): Keys;
}

const KIND = "aes-256-gcm", IV = 12, TAG = 16;

/** Null while the server has no CONNECTIONS_KEY. */
export function lockWith(secret: string): Lock | null {
  if (!secret) return null;
  const key = Buffer.from(hkdfSync("sha256", secret, "", "connections", 32));
  return {
    close(keys, bound) {
      const iv = randomBytes(IV);
      const cipher = createCipheriv(KIND, key, iv).setAAD(Buffer.from(bound));
      const text = Buffer.concat([cipher.update(JSON.stringify(keys), "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64");
    },
    open(locked, bound) {
      const all = Buffer.from(locked, "base64");
      try {
        const plain = createDecipheriv(KIND, key, all.subarray(0, IV), { authTagLength: TAG }).setAAD(Buffer.from(bound)).setAuthTag(all.subarray(IV, IV + TAG));
        return JSON.parse(Buffer.concat([plain.update(all.subarray(IV + TAG)), plain.final()]).toString("utf8")) as Keys;
      } catch { throw new Error("Its key cannot be read, because CONNECTIONS_KEY on the server has changed. Enter the key again"); }
    },
  };
}
