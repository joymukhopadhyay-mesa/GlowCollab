import { describe, expect, it } from "vitest";
import { parseFee } from "@/lib/fees";
import { isOptOut } from "@/lib/prefilter";
import { classifyFallback } from "@/lib/fallback";

describe("fee parsing", () => {
  it.each([
    ["12k", 12000],
    ["Can you do 12K?", 12000],
    ["₹12,000", 12000],
    ["12000/-", 12000],
    ["Rs. 15,500 please", 15500],
    ["INR 9000", 9000],
    ["1.2L", 120000],
    ["1.5 lakh", 150000],
    ["1,20,000", 120000],
    ["12.5k", 12500],
    ["I have 50k followers, my fee is 15k", 15000],
    ["Another brand offered 20k. I'd do it for 16,000", 16000],
  ])("%s -> %d", (text, fee) => {
    expect(parseFee(text)).toBe(fee);
  });

  it.each(["1 Reel and 2 Stories", "Can we post by 2026-12-15?", "Sounds good!", "I can do 2 reels", "Deadline 15/12/2026 works"])(
    "no fee in %s",
    (text) => {
      expect(parseFee(text)).toBeNull();
    },
  );
});

describe("opt-out prefilter", () => {
  it.each([
    "Please don't email me again",
    "Do not contact me",
    "unsubscribe",
    "Stop contacting me.",
    "Please remove me from your list",
    "I want to opt out",
    "Don’t email me (curly apostrophe)",
  ])("detects %s", (t) => expect(isOptOut(t)).toBe(true));

  it.each(["Yes, sounds good", "Stop by our studio", "Email me the contract"])("ignores %s", (t) =>
    expect(isOptOut(t)).toBe(false),
  );
});

describe("fallback classifier", () => {
  it.each([
    ["Yes, sounds good!", "ACCEPT", null],
    ["Could you do 12k?", "COUNTER", 12000],
    ["Yes at 13,000", "COUNTER", 13000],
    ["Sorry, not interested.", "DECLINE", null],
    ["Great product, but not for me", "DECLINE", null],
    ["Hmm, what is the product exactly?", "UNCLEAR", null],
    ["Can you pay more?", "UNCLEAR", null],
    ["Stop emailing me", "OPT_OUT", null],
    ["Thanks for thinking of me, but I'm fully booked this month.", "DECLINE", null],
    ["Sorry, my schedule is full until January", "DECLINE", null],
    ["I'm at capacity right now, unable to take this on", "DECLINE", null],
  ])("%s -> %s", (text, intent, fee) => {
    const c = classifyFallback(text);
    expect(c.intent).toBe(intent);
    expect(c.fee).toBe(fee);
  });

  it("flags exclusivity and ad usage rights", () => {
    expect(classifyFallback("Only if you need exclusivity, which costs extra").out_of_scope).toEqual(["exclusivity"]);
    expect(classifyFallback("Do you want to use my content in ads? That's extra.").out_of_scope).toEqual(["ad_usage_rights"]);
    const both = classifyFallback("12k with exclusivity and usage rights");
    expect(both.intent).toBe("OUT_OF_SCOPE");
    expect(both.out_of_scope).toEqual(["exclusivity", "ad_usage_rights"]);
    expect(both.fee).toBe(12000);
    expect(both.deal_intent).toBe("COUNTER");
  });
});
