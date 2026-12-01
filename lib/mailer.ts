// Sends via Resend, or just records to the outbox. Never throws; per-email errors are recorded.
import { Resend } from "resend";
import type { EmailRecord, OutgoingEmail } from "./types";

type Env = Record<string, string | undefined>;

export interface ResendLike {
  emails: {
    send(payload: {
      from: string;
      to: string[];
      subject: string;
      text: string;
      replyTo?: string;
    }): Promise<{ data?: unknown; error?: { message?: string; name?: string } | null }>;
  };
}

export interface DeliverOptions {
  /** The request explicitly asked for real sending (UI checkbox / send_real=true). */
  sendReal?: boolean;
  env?: Env;
  /** Injected in tests. */
  resend?: ResendLike;
  /** Gap between real sends (Resend's default rate limit is a few requests per second). */
  delayMs?: number;
  timeoutMs?: number;
}

/** Real sending needs BOTH the server flag SEND_REAL_EMAILS=true AND an explicit request. */
export function realSendingEnabled(requested: boolean | undefined, env: Env = process.env): boolean {
  return requested === true && (env.SEND_REAL_EMAILS ?? "").trim().toLowerCase() === "true";
}

function record(e: OutgoingEmail, sent: boolean, error: string | null): EmailRecord {
  return { to: e.to, subject: e.subject, body: e.body, sent, error };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`email send timed out after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (err) => {
        clearTimeout(t);
        reject(err);
      },
    );
  });
}

export interface SendOneResult {
  sent: boolean;
  error: string | null;
  provider_id: string | null;
}

/**
 * Live mode: send one email now (optionally with Reply-To). Still gated by SEND_REAL_EMAILS=true;
 * otherwise it is only recorded. Never throws.
 */
export async function sendOne(
  e: OutgoingEmail,
  opts: { env?: Env; resend?: ResendLike; replyTo?: string | null; timeoutMs?: number } = {},
): Promise<SendOneResult> {
  const env = opts.env ?? process.env;
  if (!realSendingEnabled(true, env)) {
    // Recorded only (same as the simulation outbox): not an error, just not sent.
    return { sent: false, error: null, provider_id: null };
  }
  try {
    let client = opts.resend;
    if (!client) {
      if (!env.RESEND_API_KEY) return { sent: false, error: "RESEND_API_KEY is not set", provider_id: null };
      client = new Resend(env.RESEND_API_KEY) as unknown as ResendLike;
    }
    const res = await withTimeout(
      client.emails.send({
        from: env.EMAIL_FROM || "onboarding@resend.dev",
        to: [e.to],
        subject: e.subject,
        text: e.body,
        ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      }),
      opts.timeoutMs ?? 10000,
    );
    if (res?.error) return { sent: false, error: res.error.message || res.error.name || "Resend error", provider_id: null };
    const id = (res?.data as { id?: string } | undefined)?.id ?? null;
    return { sent: true, error: null, provider_id: id };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : String(err), provider_id: null };
  }
}

export async function deliver(emails: OutgoingEmail[], opts: DeliverOptions = {}): Promise<EmailRecord[]> {
  const env = opts.env ?? process.env;
  if (!realSendingEnabled(opts.sendReal, env)) {
    return emails.map((e) => record(e, false, null));
  }

  let client: ResendLike | undefined = opts.resend;
  if (!client) {
    const key = env.RESEND_API_KEY;
    if (!key) return emails.map((e) => record(e, false, "RESEND_API_KEY is not set"));
    try {
      client = new Resend(key) as unknown as ResendLike;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return emails.map((e) => record(e, false, msg));
    }
  }

  const from = env.EMAIL_FROM || "onboarding@resend.dev";
  const delayMs = opts.delayMs ?? 600;
  const timeoutMs = opts.timeoutMs ?? 10000;
  const out: EmailRecord[] = [];
  for (let i = 0; i < emails.length; i++) {
    const e = emails[i];
    if (i > 0 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    try {
      const res = await withTimeout(
        client.emails.send({ from, to: [e.to], subject: e.subject, text: e.body }),
        timeoutMs,
      );
      if (res?.error) out.push(record(e, false, res.error.message || res.error.name || "Resend error"));
      else out.push(record(e, true, null));
    } catch (err) {
      out.push(record(e, false, err instanceof Error ? err.message : String(err)));
    }
  }
  return out;
}
