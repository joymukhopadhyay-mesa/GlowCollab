import { describe, expect, it, vi } from "vitest";
import { deliver, realSendingEnabled } from "@/lib/mailer";
import { runCampaign } from "@/lib/run";
import type { OutgoingEmail } from "@/lib/types";
import { POST, GET as RUN_GET } from "@/app/api/run/route";
import { GET as HEALTH } from "@/app/api/health/route";
import { buildWorkbook, SAMPLE_REPLIES, SAMPLE_SUMMARY } from "./fixtures";

const emails: OutgoingEmail[] = [
  { to: "a@example.com", subject: "[INV-001] x", body: "b", kind: "offer" },
  { to: "b@example.com", subject: "[INV-002] y", body: "c", kind: "offer" },
  { to: "c@example.com", subject: "[INV-003] z", body: "d", kind: "offer" },
];

describe("mailer", () => {
  it("only sends for real when BOTH the env flag and the request ask for it", () => {
    expect(realSendingEnabled(true, { SEND_REAL_EMAILS: "true" })).toBe(true);
    expect(realSendingEnabled(false, { SEND_REAL_EMAILS: "true" })).toBe(false);
    expect(realSendingEnabled(true, { SEND_REAL_EMAILS: "false" })).toBe(false);
    expect(realSendingEnabled(true, {})).toBe(false);
    expect(realSendingEnabled(undefined, { SEND_REAL_EMAILS: "true" })).toBe(false);
  });

  it("records to the outbox by default without touching Resend", async () => {
    const send = vi.fn();
    const out = await deliver(emails, { env: { SEND_REAL_EMAILS: "true" }, resend: { emails: { send } } });
    expect(send).not.toHaveBeenCalled();
    expect(out.map((e) => [e.sent, e.error])).toEqual([[false, null], [false, null], [false, null]]);
  });

  it("send_real requested but server flag off -> nothing sent", async () => {
    const send = vi.fn();
    const out = await deliver(emails, { sendReal: true, env: { SEND_REAL_EMAILS: "false" }, resend: { emails: { send } } });
    expect(send).not.toHaveBeenCalled();
    expect(out.every((e) => !e.sent)).toBe(true);
  });

  it("records a Resend failure on that email and continues", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ data: { id: "1" }, error: null })
      .mockResolvedValueOnce({ data: null, error: { name: "validation_error", message: "You can only send testing emails to your own email address" } })
      .mockRejectedValueOnce(new Error("socket hang up"));
    const out = await deliver(emails, {
      sendReal: true,
      env: { SEND_REAL_EMAILS: "true", EMAIL_FROM: "onboarding@resend.dev" },
      resend: { emails: { send } },
      delayMs: 0,
    });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[0][0]).toMatchObject({ from: "onboarding@resend.dev", to: ["a@example.com"], subject: "[INV-001] x" });
    expect(out.map((e) => e.sent)).toEqual([true, false, false]);
    expect(out[1].error).toMatch(/testing emails/);
    expect(out[2].error).toBe("socket hang up");
  });

  it("reports a missing RESEND_API_KEY per email instead of crashing", async () => {
    const out = await deliver(emails, { sendReal: true, env: { SEND_REAL_EMAILS: "true" } });
    expect(out.every((e) => e.sent === false && e.error === "RESEND_API_KEY is not set")).toBe(true);
  });

  it("runCampaign never sends for real unless asked", async () => {
    const send = vi.fn();
    const res = await runCampaign(buildWorkbook(), SAMPLE_REPLIES, { env: { SEND_REAL_EMAILS: "true" }, resend: { emails: { send } } });
    expect(send).not.toHaveBeenCalled();
    expect(res.emails.every((e) => e.sent === false && e.error === null)).toBe(true);
  });
});

function form(fields: Record<string, string | Blob>): Request {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://localhost/api/run", { method: "POST", body: fd });
}

const xlsxBlob = (bytes: Uint8Array) =>
  new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

describe("API routes", () => {
  it("GET /api/health -> { ok: true }", async () => {
    const res = await HEALTH();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("POST /api/run returns the full result shape with HTTP 200", async () => {
    const res = await POST(form({ file: xlsxBlob(buildWorkbook()), replies: JSON.stringify(SAMPLE_REPLIES) }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["emails", "errors", "ok", "results", "summary_text"]);
    expect(body.ok).toBe(true);
    expect(body.summary_text).toBe(SAMPLE_SUMMARY);
    expect(Object.keys(body.emails[0]).sort()).toEqual(["body", "error", "sent", "subject", "to"]);
    expect(Object.keys(body.results[0]).sort()).toEqual(["classifier", "fee", "invite_id", "status"]);
  });

  it("works with no replies field at all", async () => {
    const body = await (await POST(form({ file: xlsxBlob(buildWorkbook()) }))).json();
    expect(body.ok).toBe(true);
    expect(body.results.every((r: { status: string }) => r.status === "NO_RESPONSE")).toBe(true);
  });

  it("missing file -> 200 with a clear error", async () => {
    const res = await POST(form({ replies: "{}" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.errors[0]).toMatch(/No file uploaded/);
  });

  it("non-multipart body -> 200 with a clear error", async () => {
    const res = await POST(new Request("http://localhost/api/run", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }));
    expect(res.status).toBe(200);
    expect((await res.json()).errors[0]).toMatch(/multipart\/form-data/);
  });

  it("bad replies JSON -> 200 with a clear error and no emails", async () => {
    const body = await (await POST(form({ file: xlsxBlob(buildWorkbook()), replies: "{oops" }))).json();
    expect(body.ok).toBe(false);
    expect(body.errors[0]).toMatch(/replies: not valid JSON/);
    expect(body.emails).toEqual([]);
  });

  it("a text file pretending to be xlsx -> 200 with a clear error", async () => {
    const body = await (await POST(form({ file: new Blob(["hello"], { type: "text/plain" }) }))).json();
    expect(body).toMatchObject({ ok: false, errors: ["The uploaded file is not a readable .xlsx workbook"] });
  });

  it("send_real=true without the server flag still sends nothing", async () => {
    const body = await (await POST(form({ file: xlsxBlob(buildWorkbook()), send_real: "true" }))).json();
    expect(body.emails.every((e: { sent: boolean }) => e.sent === false)).toBe(true);
  });

  it("GET /api/run explains how to call it (200, ok:false)", async () => {
    const res = await RUN_GET();
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(false);
  });
});
