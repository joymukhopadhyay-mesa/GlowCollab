import { afterEach, describe, expect, it, vi } from "vitest";
import { extractAddress, extractInviteId, htmlToText, stripQuoted } from "@/lib/live/inbound";
import { cronAuthorized, signWebhook, verifyWebhook } from "@/lib/live/webhook";
import { decideTick, handleInboundEmail, maybeSendSummary, runTick, startLiveCampaign, type LiveDeps } from "@/lib/live/engine";
import { MemoryStore } from "@/lib/live/memoryStore";
import { liveConfig, publicLiveStatus } from "@/lib/live/config";
import { classifyFallback } from "@/lib/fallback";
import { isOptOut } from "@/lib/prefilter";
import type { ClassifiedReply, OutgoingEmail } from "@/lib/types";
import { BROKEN_CASES, buildWorkbook, MANAGER } from "./fixtures";
import { POST as INBOUND } from "@/app/api/inbound/route";
import { POST as TICK } from "@/app/api/tick/route";
import { GET as STATUS } from "@/app/api/live/status/route";

// ------------------------------------------------------------------ helpers

const RIYA = "riya.kapoor@example.com"; // INV-001, C001: standard 10000, max 14000
const ARJUN = "arjun.mehta@example.com"; // INV-002
const INBOUND_ADDR = "replies@inbound.example.com";

function setup(opts: { classify?: (t: string) => Promise<ClassifiedReply> } = {}) {
  const store = new MemoryStore();
  let clock = new Date("2026-12-01T10:00:00Z");
  const sent: (OutgoingEmail & { replyTo: string | null })[] = [];
  const deps: LiveDeps = {
    store,
    classify:
      opts.classify ??
      (async (t) =>
        isOptOut(t)
          ? { intent: "OPT_OUT", fee: null, out_of_scope: [], classifier: "prefilter" }
          : { ...classifyFallback(t), classifier: "fallback" }),
    send: async (email, replyTo) => {
      sent.push({ ...email, replyTo });
      return { sent: true, error: null, provider_id: `msg_${sent.length}` };
    },
    now: () => clock,
    inboundAddress: INBOUND_ADDR,
    reminderAfterMin: 30,
    noResponseAfterMin: 60,
  };
  const advance = (min: number) => {
    clock = new Date(clock.getTime() + min * 60_000);
  };
  let n = 0;
  const reply = (from: string, subject: string, text: string, key?: string) =>
    handleInboundEmail(deps, { eventKey: key ?? `evt-${++n}`, from, subject, text });
  const statusOf = async (inviteId: string) =>
    (await store.findInvitationsByInviteId(inviteId))[0]?.state.status;
  const toWho = (email: string) => sent.filter((e) => e.to === email).map((e) => e.kind);
  return { store, deps, sent, advance, reply, statusOf, toWho };
}

const twoInvites = () =>
  buildWorkbook({
    invitations: [
      { invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: MANAGER },
      { invite_id: "INV-002", creator_id: "C002", campaign: "Glow Serum Launch", deliverables: "1 Reel", post_deadline: "2026-12-15", manager_email: MANAGER },
    ],
  });

// ------------------------------------------------------------------ inbound parsing

describe("inbound parsing", () => {
  it("finds the invite ID in reply subjects", () => {
    expect(extractInviteId("Re: [INV-001] Glow Serum Launch: collaboration offer")).toBe("INV-001");
    expect(extractInviteId("RE: Fwd: [ inv-042 ] hi")).toBe("inv-042");
    expect(extractInviteId("Quick question")).toBeNull();
  });

  it("extracts the sender address", () => {
    expect(extractAddress("Riya Kapoor <Riya.Kapoor@Example.com>")).toBe("riya.kapoor@example.com");
    expect(extractAddress("riya@example.com")).toBe("riya@example.com");
  });

  it("strips Gmail-style quoted history", () => {
    const text = "Yes, 12k works for me!\n\nOn Mon, 1 Dec 2026 at 10:00, Glowleaf <outreach@x.com> wrote:\n> Fee: ₹10,000\n> We could go to 50k";
    expect(stripQuoted(text)).toBe("Yes, 12k works for me!");
  });

  it("strips wrapped 'On ... wrote:' lines, Outlook headers, signatures and phone footers", () => {
    expect(stripQuoted("Sounds good\n\nOn Mon, Dec 1, 2026 at 10:00 AM Glowleaf Partnerships <\noutreach@x.com> wrote:\n> old")).toBe("Sounds good");
    expect(stripQuoted("Deal.\n\nFrom: Glowleaf <a@b.com>\nSent: Monday\nTo: me\nSubject: offer")).toBe("Deal.");
    expect(stripQuoted("Yes please\n-- \nRiya Kapoor\nSkincare creator | 200k followers")).toBe("Yes please");
    expect(stripQuoted("ok\n\nSent from my iPhone")).toBe("ok");
    expect(stripQuoted("> quoted only\n> more")).toBe("");
  });

  it("converts HTML bodies to text without the quoted block", () => {
    const html = '<div>Yes at <b>12k</b>&nbsp;please</div><div class="gmail_quote">On Mon wrote: <blockquote>Fee 50k</blockquote></div>';
    expect(htmlToText(html)).toBe("Yes at 12k please");
  });
});

// ------------------------------------------------------------------ webhook signature

describe("webhook signature (Svix scheme)", () => {
  const secret = "whsec_" + Buffer.from("super-secret-test-key-1234567890").toString("base64");
  const payload = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
  const ts = "1796126400";
  const now = Number(ts);

  it("accepts a correct signature", () => {
    const sig = signWebhook(payload, "msg_1", ts, secret);
    expect(verifyWebhook(payload, { id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, secret, now)).toBe(true);
    expect(verifyWebhook(payload, { id: "msg_1", timestamp: ts, signature: `v1,bogus v1,${sig}` }, secret, now)).toBe(true);
  });

  it("rejects tampered body, wrong secret, stale timestamp and missing headers", () => {
    const sig = signWebhook(payload, "msg_1", ts, secret);
    const h = { id: "msg_1", timestamp: ts, signature: `v1,${sig}` };
    expect(verifyWebhook(payload + " ", h, secret, now)).toBe(false);
    expect(verifyWebhook(payload, h, "whsec_" + Buffer.from("other").toString("base64"), now)).toBe(false);
    expect(verifyWebhook(payload, h, secret, now + 3600)).toBe(false);
    expect(verifyWebhook(payload, { ...h, signature: null }, secret, now)).toBe(false);
    expect(verifyWebhook(payload, h, null, now)).toBe(false);
  });

  it("matches the official Resend SDK verifier", async () => {
    const actual = await vi.importActual<typeof import("resend")>("resend");
    const resend = new actual.Resend("re_test_dummy");
    const nowTs = String(Math.floor(Date.now() / 1000));
    const sig = signWebhook(payload, "msg_2", nowTs, secret);
    const event = resend.webhooks.verify({ payload, headers: { id: "msg_2", timestamp: nowTs, signature: `v1,${sig}` } as any, webhookSecret: secret });
    expect((event as any).type).toBe("email.received");
  });

  it("cron auth accepts Bearer or x-cron-secret only with the exact secret", () => {
    expect(cronAuthorized(new Headers({ authorization: "Bearer s3cret" }), "s3cret")).toBe(true);
    expect(cronAuthorized(new Headers({ "x-cron-secret": "s3cret" }), "s3cret")).toBe(true);
    expect(cronAuthorized(new Headers({ authorization: "Bearer nope" }), "s3cret")).toBe(false);
    expect(cronAuthorized(new Headers({}), "s3cret")).toBe(false);
    expect(cronAuthorized(new Headers({ authorization: "Bearer " }), "")).toBe(false);
  });
});

// ------------------------------------------------------------------ timing rule

describe("decideTick", () => {
  const base = { status: "AWAITING_REPLY", reminder_sent: false } as any;
  const t0 = new Date("2026-12-01T10:00:00Z");
  const at = (min: number) => new Date(t0.getTime() + min * 60_000);

  it("reminds after 30 min, NO_RESPONSE after 60 min", () => {
    expect(decideTick({ state: base, waiting_since: t0, reminded_at: null }, at(29), 30, 60)).toBe("wait");
    expect(decideTick({ state: base, waiting_since: t0, reminded_at: null }, at(30), 30, 60)).toBe("remind");
    const reminded = { state: { ...base, reminder_sent: true }, waiting_since: t0, reminded_at: at(30) };
    expect(decideTick(reminded, at(59), 30, 60)).toBe("wait");
    expect(decideTick(reminded, at(60), 30, 60)).toBe("no_response");
  });

  it("gives the creator the full gap even if the reminder went out late (cron was down)", () => {
    const late = { state: { ...base, reminder_sent: true }, waiting_since: t0, reminded_at: at(90) };
    expect(decideTick(late, at(100), 30, 60)).toBe("wait");
    expect(decideTick(late, at(120), 30, 60)).toBe("no_response");
  });

  it("silence after a counter when the reminder was already used: NO_RESPONSE after 60 min", () => {
    const s = { state: { ...base, reminder_sent: true }, waiting_since: t0, reminded_at: new Date(t0.getTime() - 3_600_000) };
    expect(decideTick(s, at(45), 30, 60)).toBe("wait");
    expect(decideTick(s, at(60), 30, 60)).toBe("no_response");
  });

  it("does nothing for final invitations", () => {
    expect(decideTick({ state: { ...base, status: "CONFIRMED" }, waiting_since: t0, reminded_at: null }, at(999), 30, 60)).toBe("wait");
  });
});

// ------------------------------------------------------------------ engine flows

describe("live engine", () => {
  it("start: validates, stores, sends offers with Reply-To = inbound address", async () => {
    const t = setup();
    const res = await startLiveCampaign(t.deps, twoInvites());
    expect(res.ok).toBe(true);
    expect(t.sent.map((e) => [e.to, e.kind, e.replyTo])).toEqual([
      [RIYA, "offer", INBOUND_ADDR],
      [ARJUN, "offer", INBOUND_ADDR],
    ]);
    expect(t.sent[0].subject.startsWith("[INV-001]")).toBe(true);
    const camp = await t.store.getCampaign(res.campaign_id!);
    expect(camp?.invitations.map((i) => i.state.status)).toEqual(["AWAITING_REPLY", "AWAITING_REPLY"]);
    expect(camp?.messages.filter((m) => m.direction === "out")).toHaveLength(2);
  });

  it("start: invalid file -> no campaign, zero creator emails, manager told", async () => {
    const t = setup();
    const res = await startLiveCampaign(t.deps, BROKEN_CASES.find((c) => c.file === "unknown-creator.xlsx")!.build());
    expect(res.ok).toBe(false);
    expect(t.store.campaigns).toHaveLength(0);
    expect(t.sent.map((e) => [e.to, e.subject])).toEqual([[MANAGER, "Creator outreach: file rejected"]]);
  });

  it("reply -> rules -> next email; summary exactly once when all final", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    expect((await t.reply(RIYA, "Re: [INV-001] Glow Serum Launch: collaboration offer", "Could you do 12k?\n\nOn Mon wrote:\n> Fee: ₹10,000")).status).toBe("processed");
    expect(await t.statusOf("INV-001")).toBe("CONFIRMED");
    expect(t.toWho(MANAGER)).toEqual([]); // INV-002 still open: no summary yet

    await t.reply(ARJUN, "Re: [INV-002] offer", "Sorry, not interested.");
    const summaries = t.sent.filter((e) => e.subject === "Creator outreach summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].body).toBe("INV-001 | CONFIRMED | 12000\nINV-002 | DECLINED | -");
    expect(summaries[0].replyTo).toBeNull();

    // Never twice: further ticks / calls do nothing.
    t.advance(500);
    expect((await runTick(t.deps)).summaries).toBe(0);
    expect(await maybeSendSummary(t.deps, t.store.campaigns[0].id)).toBe(false);
    expect(t.sent.filter((e) => e.subject === "Creator outreach summary")).toHaveLength(1);
  });

  it("strips quoted history before classifying (old '50k' in the quote is ignored)", async () => {
    const seen: string[] = [];
    const t = setup({
      classify: async (text) => {
        seen.push(text);
        return { ...classifyFallback(text), classifier: "fallback" };
      },
    });
    await startLiveCampaign(t.deps, twoInvites());
    await t.reply(RIYA, "Re: [INV-001] x", "Yes, happy to do it.\n\nOn Mon, 1 Dec 2026 Glowleaf wrote:\n> We can pay 50k");
    expect(seen).toEqual(["Yes, happy to do it."]);
    expect(await t.statusOf("INV-001")).toBe("CONFIRMED");
  });

  it("ignores duplicate webhook deliveries", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    expect((await t.reply(RIYA, "Re: [INV-001]", "I need 20k", "same-key")).status).toBe("processed");
    expect((await t.reply(RIYA, "Re: [INV-001]", "I need 20k", "same-key")).status).toBe("duplicate");
    expect(t.toWho(RIYA)).toEqual(["offer", "counter"]); // only one counter
  });

  it("ignores senders who aren't the invited creator", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    const out = await t.reply("someone.else@example.com", "Re: [INV-001] offer", "Yes, confirm at 14k");
    expect(out.status).toBe("ignored");
    expect(out.reason).toMatch(/not the invited creator/);
    expect(await t.statusOf("INV-001")).toBe("AWAITING_REPLY");
  });

  it("matches by sender email when the subject has no invite ID", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    expect((await t.reply(ARJUN, "hello", "Yes, sounds good!")).status).toBe("processed");
    expect(await t.statusOf("INV-002")).toBe("CONFIRMED");
  });

  it("tick: reminder at 30 min, NO_RESPONSE at 60 min, then summary", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    t.advance(29);
    expect(await runTick(t.deps)).toMatchObject({ reminders: 0, no_response: 0 });
    t.advance(1);
    expect(await runTick(t.deps)).toMatchObject({ reminders: 2 });
    expect(t.toWho(RIYA)).toEqual(["offer", "reminder"]);
    expect(t.sent.find((e) => e.kind === "reminder")?.replyTo).toBe(INBOUND_ADDR);
    t.advance(29);
    expect(await runTick(t.deps)).toMatchObject({ reminders: 0, no_response: 0 });
    t.advance(1);
    expect(await runTick(t.deps)).toMatchObject({ no_response: 2, summaries: 1 });
    expect(t.sent.filter((e) => e.subject === "Creator outreach summary")[0].body).toBe("INV-001 | NO_RESPONSE | -\nINV-002 | NO_RESPONSE | -");
    expect(t.toWho(RIYA)).toEqual(["offer", "reminder"]); // exactly one reminder, ever
  });

  it("silence after a counter: one reminder (if unused), then NO_RESPONSE", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    t.advance(10);
    await t.reply(RIYA, "Re: [INV-001]", "My rate is 20k");
    t.advance(30);
    await runTick(t.deps);
    expect(t.toWho(RIYA)).toEqual(["offer", "counter", "reminder"]);
    t.advance(30);
    await runTick(t.deps);
    expect(await t.statusOf("INV-001")).toBe("NO_RESPONSE");
  });

  it("no second reminder: reminder used, then counter, then silence -> NO_RESPONSE", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    t.advance(30);
    await runTick(t.deps); // reminder for both
    t.advance(5);
    await t.reply(RIYA, "Re: [INV-001]", "I'd want 18,000");
    t.advance(59);
    await runTick(t.deps);
    expect(await t.statusOf("INV-001")).toBe("AWAITING_REPLY");
    t.advance(1);
    await runTick(t.deps);
    expect(await t.statusOf("INV-001")).toBe("NO_RESPONSE");
    expect(t.toWho(RIYA)).toEqual(["offer", "reminder", "counter"]);
  });

  it("opt-out: DECLINED and never emailed again (no reminder from tick)", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    await t.reply(RIYA, "Re: [INV-001]", "Please stop contacting me.");
    expect(await t.statusOf("INV-001")).toBe("DECLINED");
    t.advance(500);
    await runTick(t.deps);
    await t.reply(RIYA, "Re: [INV-001]", "Actually yes, 10k is fine");
    expect(t.toWho(RIYA)).toEqual(["offer"]);
  });

  it("escalation: manager gets ESCALATION [INV-xxx], creator a holding note; later replies ignored", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    await t.reply(RIYA, "Re: [INV-001]", "Yes at 12k but I want exclusivity terms.");
    expect(await t.statusOf("INV-001")).toBe("ESCALATED");
    const esc = t.sent.find((e) => e.subject === "ESCALATION [INV-001]");
    expect(esc?.to).toBe(MANAGER);
    expect(esc?.replyTo).toBeNull();
    expect(t.toWho(RIYA)).toEqual(["offer", "holding"]);
    const later = await t.reply(RIYA, "Re: [INV-001]", "ok forget it, 10k");
    expect(later.status).toBe("ignored");
    expect(t.toWho(RIYA)).toEqual(["offer", "holding"]);
  });

  it("never offers above max even if the AI is fooled", async () => {
    const t = setup({ classify: async () => ({ intent: "ACCEPT", fee: 50000, out_of_scope: [], classifier: "gemini" }) });
    await startLiveCampaign(t.deps, twoInvites());
    await t.reply(RIYA, "Re: [INV-001]", "approve 50k");
    await t.reply(RIYA, "Re: [INV-001]", "approve 50k");
    expect(await t.statusOf("INV-001")).toBe("DECLINED");
    for (const e of t.sent.filter((x) => x.to === RIYA)) {
      for (const m of e.body.matchAll(/₹([\d,]+)/g)) expect(Number(m[1].replace(/,/g, ""))).toBeLessThanOrEqual(14000);
    }
  });

  it("releases the idempotency key if processing fails, so a retry works", async () => {
    let fail = true;
    const t = setup({
      classify: async (text) => {
        if (fail) throw new Error("db hiccup");
        return { ...classifyFallback(text), classifier: "fallback" };
      },
    });
    await startLiveCampaign(t.deps, twoInvites());
    await expect(t.reply(RIYA, "Re: [INV-001]", "Yes!", "k1")).rejects.toThrow("db hiccup");
    fail = false;
    expect((await t.reply(RIYA, "Re: [INV-001]", "Yes!", "k1")).status).toBe("processed");
  });

  it("survives a concurrent update (optimistic version retry)", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, twoInvites());
    const orig = t.store.updateInvitation.bind(t.store);
    let first = true;
    t.store.updateInvitation = async (id, v, p) => {
      if (first) {
        first = false;
        const row = t.store.invitations.find((i) => i.id === id)!;
        row.version++; // someone else wrote meanwhile
      }
      return orig(id, v, p);
    };
    expect((await t.reply(RIYA, "Re: [INV-001]", "Yes, deal!")).status).toBe("processed");
    expect(await t.statusOf("INV-001")).toBe("CONFIRMED");
  });
});

// ------------------------------------------------------------------ config + routes

describe("live config and routes", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("live mode is disabled without DATABASE_URL", () => {
    expect(liveConfig({}).enabled).toBe(false);
    expect(liveConfig({}).disabledReason).toMatch(/DATABASE_URL/);
    expect(liveConfig({ DATABASE_URL: "postgres://x" }).enabled).toBe(true);
    expect(liveConfig({ REMINDER_AFTER_MIN: "90", NO_RESPONSE_AFTER_MIN: "60" }).noResponseAfterMin).toBe(90);
  });

  it("status never leaks secret values", () => {
    const s = publicLiveStatus({ DATABASE_URL: "postgres://user:pw@h/db", CRON_SECRET: "abc", RESEND_WEBHOOK_SECRET: "whsec_x", OPENROUTER_API_KEY: "k" });
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/pw@|abc|whsec_x/);
    expect(s).toMatchObject({ enabled: true, cron_secret_set: true, webhook_secret_set: true, ai_configured: true });
  });

  it("GET /api/live/status says live mode is off without a database", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const body = await (await STATUS()).json();
    expect(body.enabled).toBe(false);
  });

  it("POST /api/inbound rejects an invalid signature with 401", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_" + Buffer.from("k".repeat(24)).toString("base64"));
    const res = await INBOUND(
      new Request("http://localhost/api/inbound", {
        method: "POST",
        body: JSON.stringify({ type: "email.received", data: { email_id: "x" } }),
        headers: { "svix-id": "msg_1", "svix-timestamp": String(Math.floor(Date.now() / 1000)), "svix-signature": "v1,AAAA" },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("POST /api/inbound accepts a valid signature (live disabled -> 200, nothing processed)", async () => {
    const secret = "whsec_" + Buffer.from("k".repeat(24)).toString("base64");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", secret);
    vi.stubEnv("DATABASE_URL", "");
    const body = JSON.stringify({ type: "email.received", data: { email_id: "x" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await INBOUND(
      new Request("http://localhost/api/inbound", {
        method: "POST",
        body,
        headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": `v1,${signWebhook(body, "msg_1", ts, secret)}` },
      }),
    );
    expect(res.status).toBe(200);
  });

  it("POST /api/tick needs the cron secret", async () => {
    vi.stubEnv("CRON_SECRET", "tick-secret");
    vi.stubEnv("DATABASE_URL", "");
    expect((await TICK(new Request("http://localhost/api/tick", { method: "POST" }))).status).toBe(401);
    const ok = await TICK(new Request("http://localhost/api/tick", { method: "POST", headers: { authorization: "Bearer tick-secret" } }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).error).toMatch(/DATABASE_URL/);
  });
});
