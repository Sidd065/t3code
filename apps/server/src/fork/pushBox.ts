/**
 * Encrypts what a server and a phone tell each other: AES-256-GCM, with the nonce in front and the
 * tag at the end, all in Base64. The way is part of it, so nobody can send a text back.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the phone's Java library has the same cipher
import * as NodeCrypto from "node:crypto";

const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

type Way = "to-phone" | "to-server";

export function seal(key: string, way: Way, text: string): string {
  const nonce = NodeCrypto.randomBytes(NONCE_BYTES);
  const cipher = NodeCrypto.createCipheriv(CIPHER, Buffer.from(key, "base64"), nonce);
  cipher.setAAD(Buffer.from(way));
  return Buffer.concat([
    nonce,
    cipher.update(text, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

/** The text, or null when somebody without the key wrote it, or changed it. */
export function open(key: string, way: Way, box: string): string | null {
  const bytes = Buffer.from(box, "base64");
  if (bytes.length < NONCE_BYTES + TAG_BYTES) return null;
  const decipher = NodeCrypto.createDecipheriv(
    CIPHER,
    Buffer.from(key, "base64"),
    bytes.subarray(0, NONCE_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(way));
  decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
  try {
    const text = decipher.update(bytes.subarray(NONCE_BYTES, -TAG_BYTES));
    return Buffer.concat([text, decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
