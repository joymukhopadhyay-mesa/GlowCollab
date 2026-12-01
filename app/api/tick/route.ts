// POST (or GET) /api/tick — called every few minutes by an external cron (cron-job.org).
// Auth: header "Authorization: Bearer <CRON_SECRET>" or "x-cron-secret: <CRON_SECRET>".
import { NextResponse } from "next/server";
import { liveConfig } from "@/lib/live/config";
import { cronAuthorized } from "@/lib/live/webhook";
import { liveDepsFromEnv } from "@/lib/live/deps";
import { runTick } from "@/lib/live/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request) {
  const cfg = liveConfig();
  if (!cronAuthorized(req.headers, cfg.cronSecret)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!cfg.enabled) return NextResponse.json({ ok: false, error: cfg.disabledReason });
  try {
    const result = await runTick(await liveDepsFromEnv());
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export const POST = handle;
export const GET = handle;
