// Live-mode configuration from environment variables. Never exposes secret values.
type Env = Record<string, string | undefined>;

export interface LiveConfig {
  enabled: boolean;
  disabledReason: string | null;
  databaseUrl: string | null;
  inboundAddress: string | null;
  webhookSecret: string | null;
  cronSecret: string | null;
  reminderAfterMin: number;
  noResponseAfterMin: number;
  sendingReal: boolean;
}

function positiveNumber(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function liveConfig(env: Env = process.env): LiveConfig {
  const databaseUrl = env.DATABASE_URL?.trim() || null;
  const reminderAfterMin = positiveNumber(env.REMINDER_AFTER_MIN, 30);
  const noResponseAfterMin = Math.max(positiveNumber(env.NO_RESPONSE_AFTER_MIN, 60), reminderAfterMin);
  return {
    enabled: Boolean(databaseUrl),
    disabledReason: databaseUrl ? null : "Live mode is disabled: DATABASE_URL is not set",
    databaseUrl,
    inboundAddress: env.INBOUND_ADDRESS?.trim() || null,
    webhookSecret: env.RESEND_WEBHOOK_SECRET?.trim() || null,
    cronSecret: env.CRON_SECRET?.trim() || null,
    reminderAfterMin,
    noResponseAfterMin,
    sendingReal: (env.SEND_REAL_EMAILS ?? "").trim().toLowerCase() === "true",
  };
}

/** Safe-to-show status (booleans only, no secret values). */
export function publicLiveStatus(env: Env = process.env) {
  const c = liveConfig(env);
  return {
    enabled: c.enabled,
    reason: c.disabledReason,
    database: Boolean(c.databaseUrl),
    sending_real: c.sendingReal,
    inbound_address: c.inboundAddress,
    webhook_secret_set: Boolean(c.webhookSecret),
    cron_secret_set: Boolean(c.cronSecret),
    ai_configured: Boolean(env.OPENROUTER_API_KEY),
    resend_configured: Boolean(env.RESEND_API_KEY),
    email_from: env.EMAIL_FROM || "onboarding@resend.dev",
    reminder_after_min: c.reminderAfterMin,
    no_response_after_min: c.noResponseAfterMin,
  };
}

export type PublicLiveStatus = ReturnType<typeof publicLiveStatus>;
