// A creator asking to change the deliverables must be escalated, never confirmed (README decision 53).
import { describe, expect, it, vi } from "vitest";
import { asksToChangeDeliverables, countUnits } from "@/lib/deliverables";
import { classifyFallback } from "@/lib/fallback";
import { classifyReply } from "@/lib/classify";
import { runCampaign } from "@/lib/run";
import { handleInboundEmail, startLiveCampaign, type LiveDeps } from "@/lib/live/engine";
import { MemoryStore } from "@/lib/live/memoryStore";
import { isOptOut } from "@/lib/prefilter";
import type { OutgoingEmail } from "@/lib/types";
import type { ClassifiedReply } from "@/lib/types";
import { baseCreators, baseInvitations, buildWorkbook, MANAGER } from "./fixtures";

const OFFER = "1 Reel and 2 Stories"; // INV-001 in the fixtures
const REAL_REPLY = "Hey i am interested in the opportunity but can we do 1 reel and 1 story but\nin 12000.";

describe("deliverables change detector", () => {
  it("counts units in deliverables text", () => {
    expect(Object.fromEntries(countUnits("1 Reel and 2 Stories"))).toEqual({ reel: 1, story: 2 });
    expect(Object.fromEntries(countUnits("one reel, an Instagram post and two stories"))).toEqual({ reel: 1, post: 1, story: 2 });
  });

  it.each([
    REAL_REPLY,
    "Yes at 12k but only 1 reel",
    "Can I skip the stories and just do the reel for 10k?",
    "I'd rather do 2 reels instead of stories",
    "Fine with 10k if we do a post instead of the reel",
    "Can we do 1 reel, 2 stories and 1 extra post for 14k?",
  ])("flags: %s", (reply) => {
    expect(asksToChangeDeliverables(reply, OFFER)).toBe(true);
  });

  it.each([
    "Yes, happy to do the 1 reel and 2 stories at 10k",
    "Could you do 12k?",
    "Sounds good!",
    "Just confirming: 1 reel and 2 stories by the 15th, right? Yes from me.",
    "I have 50k followers, my fee is 15k",
  ])("does not flag: %s", (reply) => {
    expect(asksToChangeDeliverables(reply, OFFER)).toBe(false);
  });

  it("can't compare when the invitation lists no countable deliverables", () => {
    expect(asksToChangeDeliverables("I'll do 2 reels", "Content as discussed")).toBe(false);
  });

  it("fallback classifier marks it OUT_OF_SCOPE but keeps the fee", () => {
    const c = classifyFallback(REAL_REPLY, { deliverables: OFFER });
    expect(c).toMatchObject({ intent: "OUT_OF_SCOPE", fee: 12000, out_of_scope: ["deliverables_change"] });
  });
});

describe("AI classifier gets the offered deliverables and a code safety net", () => {
  const aiSays = (content: unknown) =>
    vi.fn(async (_u: unknown, _i?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 }),
    );
  const KEY = { apiKey: "test-key-not-real", timeoutMs: 500 };

  it("sends the offered deliverables as delimited data", async () => {
    const fetchImpl = aiSays({ intent: "COUNTER", fee: 12000, out_of_scope: ["deliverables_change"], deal_intent: "COUNTER" });
    const c = await classifyReply(REAL_REPLY, { ...KEY, fetchImpl }, { deliverables: OFFER });
    const body = JSON.parse(String((fetchImpl.mock.calls[0][1] as RequestInit).body));
    expect(body.messages[1].content).toContain(`<offered_deliverables>\n${OFFER}\n</offered_deliverables>`);
    expect(body.response_format.json_schema.schema.properties.out_of_scope.items.enum).toContain("deliverables_change");
    expect(c).toMatchObject({ intent: "OUT_OF_SCOPE", out_of_scope: ["deliverables_change"], fee: 12000, classifier: "gemini" });
  });

  it("adds deliverables_change even if the AI misses it (this exact reply was confirmed in the live test)", async () => {
    const fetchImpl = aiSays({ intent: "COUNTER", fee: 12000, out_of_scope: [], deal_intent: "COUNTER" });
    const c = await classifyReply(REAL_REPLY, { ...KEY, fetchImpl }, { deliverables: OFFER });
    expect(c).toMatchObject({ intent: "OUT_OF_SCOPE", out_of_scope: ["deliverables_change"], deal_intent: "COUNTER", classifier: "gemini" });
  });
});

describe("AI over-flagging is gated (test case TC-04: 'I charge 20k for a Reel.')", () => {
  const aiSays = (content: unknown) =>
    vi.fn(async (_u: unknown, _i?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 }),
    );
  const KEY = { apiKey: "test-key-not-real", timeoutMs: 500 };
  const flagged = { intent: "OUT_OF_SCOPE", fee: 20000, out_of_scope: ["deliverables_change"], deal_intent: "COUNTER" };

  it("drops the AI's deliverables_change when the reply only quotes a price for one item", async () => {
    for (const reply of ["I charge 20k for a Reel.", "My rate for a reel is 12k", "I charge 18k for the Reel, okay?"]) {
      const c = await classifyReply(reply, { ...KEY, fetchImpl: aiSays(flagged) }, { deliverables: OFFER });
      expect(c.out_of_scope).toEqual([]);
      expect(c.intent).toBe("COUNTER");
      expect(c.classifier).toBe("gemini");
    }
  });

  it("keeps the AI's label when the reply carries a change signal", async () => {
    for (const reply of ["only reels please, 12k", "Can I skip the stories? 10k then.", "Could we swap the stories for a YouTube short? 10k"]) {
      const c = await classifyReply(reply, { ...KEY, fetchImpl: aiSays(flagged) }, { deliverables: OFFER });
      expect(c).toMatchObject({ intent: "OUT_OF_SCOPE", out_of_scope: ["deliverables_change"] });
    }
  });

  it("keeps other out-of-scope items when only the deliverables label is dropped", async () => {
    const both = { intent: "OUT_OF_SCOPE", fee: 20000, out_of_scope: ["deliverables_change", "exclusivity"], deal_intent: "COUNTER" };
    const c = await classifyReply("I charge 20k for a Reel with exclusivity", { ...KEY, fetchImpl: aiSays(both) }, { deliverables: OFFER });
    expect(c.out_of_scope).toEqual(["exclusivity"]);
    expect(c.intent).toBe("OUT_OF_SCOPE");
  });

  it("TC-04 end to end: above max, counter at exactly the max, then confirmed (AI over-flags the first reply)", async () => {
    const flaky = async (text: string, ctx?: { deliverables?: string }): Promise<ClassifiedReply> =>
      classifyReply(text, { ...KEY, fetchImpl: aiSays(/20k/.test(text) ? flagged : { intent: "COUNTER", fee: 14000, out_of_scope: [], deal_intent: "COUNTER" }) }, ctx);
    // Same fees as the supplied test workbook: C004 standard 10000, max 14000.
    const roster = buildWorkbook({ creators: baseCreators.map((c) => (c.creator_id === "C004" ? { ...c, standard_fee: 10000, max_fee: 14000 } : c)) });
    const res = await runCampaign(roster, { "INV-004": ["I charge 20k for a Reel.", "Okay, 14k works for me."] }, { env: {}, classify: flaky });
    const r = res.results.find((x) => x.invite_id === "INV-004")!;
    expect(r).toMatchObject({ status: "CONFIRMED", fee: 14000 });
    expect(res.emails.filter((e) => e.subject.startsWith("[INV-004]")).map((e) => e.subject.replace(/^\[INV-004\] Glow Serum Launch: /, ""))).toEqual([
      "collaboration offer", "revised offer", "collaboration confirmed",
    ]);
  });
});

describe("simulation: deliverables change is escalated, not confirmed", () => {
  it("escalates the real-world reply", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": [REAL_REPLY] }, { env: {} });
    expect(res.results[0]).toMatchObject({ invite_id: "INV-001", status: "ESCALATED", fee: null });
    const esc = res.emails.find((e) => e.subject === "ESCALATION [INV-001]");
    expect(esc?.to).toBe(MANAGER);
    expect(esc?.body).toContain("Requested: a change to the deliverables");
    expect(esc?.body).toContain("Deliverables in the brief: 1 Reel and 2 Stories");
    expect(esc?.body).toContain("₹12,000");
    expect(res.emails.some((e) => e.subject.includes("collaboration confirmed"))).toBe(false);
    expect(res.summary_text.split("\n")[0]).toBe("INV-001 | ESCALATED | -");
  });

  it("restating the offered deliverables still confirms normally", async () => {
    const res = await runCampaign(buildWorkbook(), { "INV-001": ["Yes, happy to do the 1 reel and 2 stories at 12k"] }, { env: {} });
    expect(res.results[0]).toMatchObject({ status: "CONFIRMED", fee: 12000 });
  });

  it("passes the invitation's deliverables to a custom classifier", async () => {
    const seen: (string | undefined)[] = [];
    await runCampaign(buildWorkbook(), { "INV-003": ["yes"] }, {
      env: {},
      classify: async (t, ctx) => {
        seen.push(ctx?.deliverables);
        return { ...classifyFallback(t, ctx), classifier: "fallback" };
      },
    });
    expect(seen).toEqual([baseInvitations[2].deliverables]);
  });
});

describe("live mode: deliverables change is escalated", () => {
  it("escalates instead of confirming", async () => {
    const store = new MemoryStore();
    const sent: OutgoingEmail[] = [];
    const deps: LiveDeps = {
      store,
      classify: async (t, ctx) =>
        isOptOut(t) ? { intent: "OPT_OUT", fee: null, out_of_scope: [], classifier: "prefilter" } : { ...classifyFallback(t, ctx), classifier: "fallback" },
      send: async (e) => {
        sent.push(e);
        return { sent: true, error: null, provider_id: null };
      },
      now: () => new Date("2026-12-01T10:00:00Z"),
      inboundAddress: "replies@example.com",
      reminderAfterMin: 30,
      noResponseAfterMin: 60,
    };
    await startLiveCampaign(deps, buildWorkbook({ invitations: [baseInvitations[0]] }));
    const out = await handleInboundEmail(deps, { eventKey: "e1", from: "riya.kapoor@example.com", subject: "Re: [INV-001] offer", text: REAL_REPLY });
    expect(out.status).toBe("processed");
    expect(store.invitations[0].state.status).toBe("ESCALATED");
    expect(sent.map((e) => e.kind)).toEqual(["offer", "escalation", "holding", "summary"]);
    expect(sent.find((e) => e.kind === "summary")?.body).toBe("INV-001 | ESCALATED | -");
  });
});
