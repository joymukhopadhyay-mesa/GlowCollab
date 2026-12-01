// POST /api/run — thin adapter: multipart form -> runCampaign -> JSON (always HTTP 200 for handled cases).
//   file      = the .xlsx workbook (required)
//   replies   = JSON string, e.g. {"INV-001": ["yes", null]} (optional)
//   send_real = "true" to request real sending (also needs SEND_REAL_EMAILS=true on the server)
import { NextResponse } from "next/server";
import { runCampaign } from "@/lib/run";
import type { RunResult } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function failure(errors: string[]): RunResult {
  return { ok: false, errors, summary_text: "", results: [], emails: [] };
}

function reply(body: RunResult) {
  return NextResponse.json(body, { status: 200 });
}

export async function POST(req: Request) {
  try {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return reply(
        failure([
          'The request must be multipart/form-data with a "file" field containing the .xlsx workbook (optional fields: "replies", "send_real")',
        ]),
      );
    }

    const file = form.get("file");
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return reply(failure(['No file uploaded: send the .xlsx workbook in the "file" field']));
    }
    const bytes = new Uint8Array(await (file as Blob).arrayBuffer());

    const rawReplies = form.get("replies");
    let replies: unknown = undefined;
    if (typeof rawReplies === "string") {
      replies = rawReplies;
    } else if (rawReplies && typeof (rawReplies as Blob).text === "function") {
      replies = await (rawReplies as Blob).text();
    }

    const sendRealRaw = form.get("send_real");
    const sendReal = typeof sendRealRaw === "string" && sendRealRaw.trim().toLowerCase() === "true";

    const result = await runCampaign(bytes, replies, { sendReal });
    return reply(result);
  } catch (err) {
    return reply(failure([`Unexpected server error: ${err instanceof Error ? err.message : String(err)}`]));
  }
}

export async function GET() {
  return reply(
    failure(['Use POST with multipart/form-data: "file" (.xlsx, required), "replies" (JSON string, optional), "send_real" ("true", optional)']),
  );
}
