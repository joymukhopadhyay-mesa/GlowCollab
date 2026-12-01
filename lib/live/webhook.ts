// Resend webhooks are signed with the Svix scheme:
//   signed content = `${svix-id}.${svix-timestamp}.${raw body}`
//   key            = base64-decoded secret after the "whsec_" prefix
//   svix-signature = space-separated "v1,<base64 HMAC-SHA256>" entries
import { createHmac, timingSafeEqual } from "node:crypto";

export interface WebhookHeaders {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
}

/** Read the Svix (or Standard Webhooks) headers from a request. */
export function webhookHeaders(h: Headers): WebhookHeaders {
  return {
    id: h.get("svix-id") ?? h.get("webhook-id"),
    timestamp: h.get("svix-timestamp") ?? h.get("webhook-timestamp"),
    signature: h.get("svix-signature") ?? h.get("webhook-signature"),
  };
}

export function signWebhook(payload: string, id: string, timestamp: string, secret: string): string {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  return createHmac("sha256", key).update(`${id}.${timestamp}.${payload}`).digest("base64");
}

/** Verify a webhook using the RAW request body. Rejects stale timestamps (default ±5 minutes). */
export function verifyWebhook(
  payload: string,
  headers: WebhookHeaders,
  secret: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  try {
    if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false;
    const ts = Number(headers.timestamp);
    if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
    const expected = Buffer.from(signWebhook(payload, headers.id, headers.timestamp, secret));
    for (const part of headers.signature.split(" ")) {
      const [version, sig] = part.split(",", 2);
      if (version !== "v1" || !sig) continue;
      const given = Buffer.from(sig);
      if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Constant-time comparison for shared secrets (cron). */
export function secretsMatch(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Accepts "Authorization: Bearer <secret>" or "x-cron-secret: <secret>". */
export function cronAuthorized(h: Headers, expected: string | null | undefined): boolean {
  const auth = h.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  return secretsMatch(bearer, expected) || secretsMatch(h.get("x-cron-secret"), expected);
}
