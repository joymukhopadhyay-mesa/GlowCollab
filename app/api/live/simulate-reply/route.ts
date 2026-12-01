// POST /api/live/simulate-reply — feed a creator reply into a live campaign without real inbound email.
// Useful before the Resend receiving address is set up. Protected by CRON_SECRET (same header as /api/tick).
// JSON body: { "from": "riya@example.com", "subject": "Re: [INV-001] ...", "text": "Yes at 12k" }
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { liveConfig } from "@/lib/live/config";
import { cronAuthorized } from "@/lib/live/webhook";
import { liveDepsFromEnv } from "@/lib/live/deps";
import { handleInboundEmail } from "@/lib/live/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const cfg = liveConfig();
  if (!cronAuthorized(req.headers, cfg.cronSecret)) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if (!cfg.enabled) return NextResponse.json({ ok: false, error: cfg.disabledReason });
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.from !== "string" || typeof body.text !== "string") {
      return NextResponse.json({ ok: false, error: 'JSON body needs "from", "text" and usually "subject"' }, { status: 400 });
    }
    const outcome = await handleInboundEmail(await liveDepsFromEnv(), {
      eventKey: `sim:${randomUUID()}`,
      from: body.from,
      subject: typeof body.subject === "string" ? body.subject : "",
      text: body.text,
    });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
