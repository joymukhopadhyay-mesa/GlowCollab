// GET  /api/live/campaigns — list live campaigns with status counts.
// POST /api/live/campaigns — start a live campaign (multipart: "file" = .xlsx, optional "name").
import { NextResponse } from "next/server";
import { liveConfig } from "@/lib/live/config";
import { liveDepsFromEnv } from "@/lib/live/deps";
import { startLiveCampaign } from "@/lib/live/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  const cfg = liveConfig();
  if (!cfg.enabled) return NextResponse.json({ ok: false, errors: [cfg.disabledReason], campaigns: [] });
  try {
    const deps = await liveDepsFromEnv();
    return NextResponse.json({ ok: true, errors: [], campaigns: await deps.store.listCampaigns() });
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [err instanceof Error ? err.message : String(err)], campaigns: [] });
  }
}

export async function POST(req: Request) {
  const cfg = liveConfig();
  if (!cfg.enabled) return NextResponse.json({ ok: false, errors: [cfg.disabledReason], campaign_id: null });
  try {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ ok: false, errors: ['Send multipart/form-data with a "file" field (.xlsx)'], campaign_id: null });
    }
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ ok: false, errors: ['No file uploaded: send the .xlsx workbook in the "file" field'], campaign_id: null });
    }
    const name = form.get("name");
    const deps = await liveDepsFromEnv();
    const result = await startLiveCampaign(deps, new Uint8Array(await (file as Blob).arrayBuffer()), typeof name === "string" ? name : undefined);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ ok: false, errors: [`Unexpected error: ${err instanceof Error ? err.message : String(err)}`], campaign_id: null });
  }
}
