// GET /api/live/campaigns/:id — one campaign with every invitation's state and the full message history.
import { NextResponse } from "next/server";
import { liveConfig } from "@/lib/live/config";
import { liveDepsFromEnv } from "@/lib/live/deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const cfg = liveConfig();
  if (!cfg.enabled) return NextResponse.json({ ok: false, errors: [cfg.disabledReason] });
  try {
    const { id } = await params;
    const deps = await liveDepsFromEnv();
    const data = await deps.store.getCampaign(id);
    if (!data) return NextResponse.json({ ok: false, errors: ["Campaign not found"] }, { status: 404 });
    return NextResponse.json({
      ok: true,
      errors: [],
      ...data,
      timing: { reminder_after_min: cfg.reminderAfterMin, no_response_after_min: cfg.noResponseAfterMin },
    });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)] });
  }
}
