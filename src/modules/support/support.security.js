const crypto = require("crypto");

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function createOpaqueToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function createTicketNumber(now = new Date()) {
  const date = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `SO-${date}-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
}

function encryptionKey(secret = process.env.SUPPORT_OUTBOX_ENCRYPTION_KEY || process.env.JWT_SECRET) {
  if (!secret || String(secret).length < 32) {
    throw new Error("A 32-character JWT_SECRET or SUPPORT_OUTBOX_ENCRYPTION_KEY is required for support email encryption.");
  }
  return crypto.createHash("sha256").update(`spoken-odyssey-support-outbox:v1:${secret}`).digest();
}

function encryptEmailPayload(payload, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString("base64url")).join(".");
}

function decryptEmailPayload(value, secret) {
  const [encodedIv, encodedTag, encodedCiphertext] = String(value || "").split(".");
  if (!encodedIv || !encodedTag || !encodedCiphertext) throw new Error("Support email payload is malformed.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(secret), Buffer.from(encodedIv, "base64url"));
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(plaintext);
}

module.exports = {
  normalizeEmail,
  hashToken,
  createOpaqueToken,
  createTicketNumber,
  encryptEmailPayload,
  decryptEmailPayload,
};
