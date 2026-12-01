// GET /api/live/status — which live-mode pieces are configured (booleans only, no secret values).
import { NextResponse } from "next/server";
import { publicLiveStatus } from "@/lib/live/config";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(publicLiveStatus());
}
