// Builds real live-mode dependencies from environment variables (used by the API routes).
import { Resend } from "resend";
import { classifyOptionsFromEnv, classifyReply } from "../classify";
import { sendOne } from "../mailer";
import { liveConfig } from "./config";
import { htmlToText } from "./inbound";
import { PgStore } from "./pgStore";
import type { LiveDeps } from "./engine";

type Env = Record<string, string | undefined>;

export async function liveDepsFromEnv(env: Env = process.env): Promise<LiveDeps> {
  const cfg = liveConfig(env);
  if (!cfg.databaseUrl) throw new Error(cfg.disabledReason ?? "Live mode is disabled");
  const store = await PgStore.connect(cfg.databaseUrl);
  const aiOpts = classifyOptionsFromEnv(env);
  return {
    store,
    classify: (text, context) => classifyReply(text, aiOpts, context),
    send: (email, replyTo) => sendOne(email, { env, replyTo }),
    now: () => new Date(),
    inboundAddress: cfg.inboundAddress,
    reminderAfterMin: cfg.reminderAfterMin,
    noResponseAfterMin: cfg.noResponseAfterMin,
  };
}

/** The webhook only carries metadata; fetch the received email's body from Resend. */
export async function fetchReceivedEmail(
  emailId: string,
  env: Env = process.env,
): Promise<{ from: string; subject: string; text: string }> {
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
  const resend = new Resend(env.RESEND_API_KEY);
  const { data, error } = await resend.emails.receiving.get(emailId);
  if (error || !data) throw new Error(`Could not fetch received email ${emailId}: ${error?.message ?? "no data"}`);
  return { from: data.from, subject: data.subject ?? "", text: data.text ?? htmlToText(data.html) };
}
