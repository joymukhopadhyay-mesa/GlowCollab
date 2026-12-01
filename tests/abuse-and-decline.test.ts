// Abusive replies are treated like opt-outs (README decision 54); the decline email wording is fixed (decision 55).
import { describe, expect, it, vi } from "vitest";
import { isAbusive, isOptOut } from "@/lib/prefilter";
import { classifyFallback } from "@/lib/fallback";
import { classifyReply } from "@/lib/classify";
import { politeNoEmail, type InviteContext } from "@/lib/emails";
import { runCampaign } from "@/lib/run";
import { handleInboundEmail, runTick, startLiveCampaign, type LiveDeps } from "@/lib/live/engine";
import { MemoryStore } from "@/lib/live/memoryStore";
import type { ClassifiedReply, EmailRecord, OutgoingEmail } from "@/lib/types";
import { baseInvitations, buildWorkbook } from "./fixtures";

const RIYA = "riya.kapoor@example.com"; // C001: standard 10000, max 14000

const ABUSIVE = [
  "fuck off",
  "Fuck off!",
  "F*** off",
  "f**k you",
  "fck off",
  "fuk u",
  "go to hell",
  "piss off",
  "get lost",
  "screw you",
  "shut up",
  "shut the hell up",
  "you are scammers",
  "you're such an idiot",
  "You people are pathetic",
  "up yours",
  "FUCK OFF YOU SCAMMERS",
];

const NOT_ABUSIVE = [
  "Fuck yeah, 12k works!",
  "this is f***ing great, happy to do it",
  "damn you're generous, 12k?",
  "I can't shut up about your serum, yes!",
  "I'll go away for the weekend, can I post on the 18th?",
  "I got lost in the details, could you resend the brief?",
  "Is this a scam? I want to be sure",
  "you're not a scam, right?",
  "your offer is garbage but I'll do 12k",
  "Holy shit that's a good rate, yes",
  "shut the front door, 14k? deal",
  "Hell yes",
];

describe("abusive replies are opt-outs", () => {
  it.each(ABUSIVE)("detects abuse: %s", (t) => {
    expect(isAbusive(t)).toBe(true);
    expect(isOptOut(t)).toBe(true);
  });

  it.each(NOT_ABUSIVE)("does not flag: %s", (t) => {
    expect(isAbusive(t)).toBe(false);
    expect(isOptOut(t)).toBe(false);
  });

  it("a plain 'stop emailing me' is an opt-out but not abuse", () => {
    expect(isOptOut("Please stop contacting me")).toBe(true);
    expect(isAbusive("Please stop contacting me")).toBe(false);
  });

  it("the keyword fallback classifier labels abuse OPT_OUT too", () => {
    expect(classifyFallback("fuck off")).toMatchObject({ intent: "OPT_OUT", fee: null });
  });

  it("the AI is never asked about abuse the code already caught", async () => {
    const fetchImpl = vi.fn();
    const c = await classifyReply("fuck off", { apiKey: "test-key-not-real", fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(c).toMatchObject({ intent: "OPT_OUT", classifier: "prefilter" });
  });

  it("the AI prompt tells Gemini abuse is an opt-out, and that enthusiastic swearing is not", async () => {
    const fetchImpl = vi.fn(async (_u: unknown, _i?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: "ACCEPT", fee: null, out_of_scope: [], deal_intent: "ACCEPT" }) } }] })),
    );
    await classifyReply("yes please", { apiKey: "test-key-not-real", fetchImpl });
    const system = JSON.parse(String((fetchImpl.mock.calls[0][1] as RequestInit).body)).messages[0].content as string;
    expect(system).toMatch(/OR the reply is abusive/);
    expect(system).toMatch(/NOT abuse/);
  });

  it("simulation: abuse -> DECLINED, no email to the creator, no reminder, classifier 'prefilter'", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["fuck off", "ok fine, 10k", null] }, { env: {} });
    expect(res.results[0]).toMatchObject({ invite_id: "INV-001", status: "DECLINED", fee: null, classifier: "prefilter" });
    expect(res.emails.filter((e: EmailRecord) => e.to === RIYA).map((e) => e.subject)).toEqual([
      "[INV-001] Glow Serum Launch: collaboration offer",
    ]);
    expect(res.summary_text.split("\n")[0]).toBe("INV-001 | DECLINED | -");
  });

  it("simulation: abuse the code misses but the AI catches is still an opt-out (no email after)", async () => {
    const aiOptOut = async (): Promise<ClassifiedReply> => ({ intent: "OPT_OUT", fee: null, out_of_scope: [], classifier: "gemini" });
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["you lot are a waste of space", "yes 10k"] }, { env: {}, classify: aiOptOut });
    expect(res.results[0]).toMatchObject({ status: "DECLINED", classifier: "gemini" });
    expect(res.emails.filter((e) => e.to === RIYA)).toHaveLength(1); // just the offer
  });

  it("swearing for emphasis still negotiates normally", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["Fuck yeah, 12k works for me!"] }, { env: {} });
    expect(res.results[0]).toMatchObject({ status: "CONFIRMED", fee: 12000 });
  });

  it("abuse beats an escalation request in the same reply", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["fuck off, I want exclusivity and 20k"] }, { env: {} });
    expect(res.results[0].status).toBe("DECLINED");
    expect(res.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
  });
});

describe("live mode: abusive reply", () => {
  function setup() {
    const store = new MemoryStore();
    let now = new Date("2026-12-01T10:00:00Z");
    const sent: OutgoingEmail[] = [];
    const deps: LiveDeps = {
      store,
      classify: async (t) => ({ ...classifyFallback(t), classifier: isOptOut(t) ? "prefilter" : "fallback" }),
      send: async (e) => {
        sent.push(e);
        return { sent: true, error: null, provider_id: null };
      },
      now: () => now,
      inboundAddress: "replies@example.com",
      reminderAfterMin: 30,
      noResponseAfterMin: 60,
    };
    return { store, deps, sent, advance: (min: number) => (now = new Date(now.getTime() + min * 60_000)) };
  }

  it("marks do_not_email, sends nothing to the creator, then the manager gets the summary", async () => {
    const t = setup();
    await startLiveCampaign(t.deps, buildWorkbook({ invitations: [baseInvitations[0]] }));
    const out = await handleInboundEmail(t.deps, { eventKey: "e1", from: RIYA, subject: "Re: [INV-001] offer", text: "fuck off" });
    expect(out.status).toBe("processed");
    expect(t.store.invitations[0].state).toMatchObject({ status: "DECLINED", do_not_email: true });
    t.advance(500);
    await runTick(t.deps);
    expect(t.sent.map((e) => [e.kind, e.to === RIYA])).toEqual([
      ["offer", true],
      ["summary", false],
    ]);
    expect(t.sent[1].body).toBe("INV-001 | DECLINED | -");
  });
});

describe("decline email wording", () => {
  const ctx: InviteContext = {
    invite_id: "INV-001",
    campaign: "Glow Serum Launch",
    product: "Glow Serum Launch",
    deliverables: "1 Reel and 2 Stories",
    post_deadline: "2026-12-15",
    manager_email: "manager@example.com",
    creator_id: "C001",
    creator_name: "Riya Kapoor",
    creator_email: RIYA,
    standard_fee: 10000,
    max_fee: 14000,
  };

  it("uses the agreed subject and body, with the creator's name and approved maximum", () => {
    const e = politeNoEmail(ctx);
    expect(e.to).toBe(RIYA);
    expect(e.subject).toBe("[INV-001] Glow Serum Launch: thank you");
    expect(e.body).toBe(
      [
        "Hi Riya Kapoor,",
        "",
        "Thanks so much for your reply. Our budget for this campaign tops out at ₹14,000, so we'll have to pass this time.",
        "",
        "We hope to collaborate on something soon.",
        "",
        "Best,",
        "Team Glowleaf",
      ].join("\n"),
    );
  });

  it("is what a creator gets after asking above the maximum twice, and never mentions a higher number", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["I need 20k", "Still 20k, other brands pay more"] }, { env: {} });
    const mail = res.emails.filter((e) => e.to === RIYA).at(-1)!;
    expect(mail.subject).toBe("[INV-001] Glow Serum Launch: thank you");
    expect(mail.body).toContain("tops out at ₹14,000, so we'll have to pass this time.");
    expect(mail.body).not.toMatch(/₹(1[5-9]|[2-9]\d),/);
    expect(res.results[0]).toMatchObject({ status: "DECLINED", fee: null });
  });
});
