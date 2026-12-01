// POST /api/inbound — Resend webhook for "email.received".
// 1. Verify the Svix signature on the RAW body (401 if invalid).
// 2. Fetch the email body from Resend's Received emails API (the webhook has metadata only).
// 3. Strip quotes/signatures, classify, apply rules, save, send the next email.
import { NextResponse } from "next/server";
import { liveConfig } from "@/lib/live/config";
import { verifyWebhook, webhookHeaders } from "@/lib/live/webhook";
import { fetchReceivedEmail, liveDepsFromEnv } from "@/lib/live/deps";
import { handleInboundEmail } from "@/lib/live/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const raw = await req.text();
  const cfg = liveConfig();
  if (!verifyWebhook(raw, webhookHeaders(req.headers), cfg.webhookSecret)) {
    return NextResponse.json({ ok: false, error: "invalid webhook signature" }, { status: 401 });
  }
  if (!cfg.enabled) return NextResponse.json({ ok: false, error: cfg.disabledReason }, { status: 200 });

  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, error: "body is not JSON" }, { status: 400 });
  }
  if (event?.type !== "email.received") return NextResponse.json({ ok: true, ignored: `event ${event?.type ?? "unknown"}` });

  const emailId: string | undefined = event?.data?.email_id;
  if (!emailId) return NextResponse.json({ ok: true, ignored: "no email_id" });

  try {
    const deps = await liveDepsFromEnv();
    const email = await fetchReceivedEmail(emailId);
    const outcome = await handleInboundEmail(deps, {
      eventKey: `resend:${emailId}`,
      from: email.from || event.data.from,
      subject: email.subject || event.data.subject,
      text: email.text,
    });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (err) {
    // 500 so Resend retries later; the idempotency key was released.
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
