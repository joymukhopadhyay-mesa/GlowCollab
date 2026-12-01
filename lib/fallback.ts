// Deterministic keyword/regex classifier, used whenever Gemini is unavailable.
import type { Classification, DealIntent, OutOfScopeItem, ReplyContext } from "./types";
import { parseFee } from "./fees";
import { asksToChangeDeliverables } from "./deliverables";
import { isOptOut, normaliseText } from "./prefilter";

const EXCLUSIVITY_RE = /\bexclusiv\w*|\bnon[\s-]?compete\b|\bonly (work|partner) with (you|glowleaf)\b/;
const AD_RIGHTS_RE =
  /\b(ad|ads|advert\w*)\s+(usage|use|rights?)\b|\busage\s+rights?\b|\bad\s+rights?\b|\bwhitelist\w*|\bpaid\s+(ads?|media|usage|promotion|amplification)\b|\bspark\s+ads?\b|\bboost(ed|ing)?\s+(my\s+|the\s+)?(post|content|reel|video)s?\b|\b(use|reuse|re-use|repurpose|run)\b[^.?!]{0,40}\b(ads?|advertis\w*|commercials?)\b/;

const STRONG_DECLINE_RE =
  /\b(not interested|no thanks|no thank you|i'?ll pass|i will pass|pass on this|have to pass|going to pass|gonna pass|i decline|i'?ll decline|i must decline|not for me|not this time|count me out|i'?m out|no,? sorry|sorry,? no|i'?ll skip|skip this one)\b/;
const DECLINE_RE =
  /\b(decline|can'?t (do|take|commit|make)|cannot (do|take|commit|make)|won'?t be able|will not be able|not able to|not available|unavailable|regretfully|not possible for me|busy|fully booked|booked up|booked solid|fully committed|at capacity|no capacity|no availability|no slots?|schedule is full|unable to)\b/;
const ACCEPT_RE =
  /\b(yes|yeah|yep|yup|sure|sounds good|sounds great|sounds perfect|works for me|that works|it'?s a deal|deal|agreed|i agree|i accept|accept(ed)?|happy to|glad to|count me in|i'?m in|let'?s do (it|this)|absolutely|definitely|of course|confirm(ed)?|okay|ok|perfect|great|done|on board|i'?m game|go ahead)\b/;
const ACCEPT_OFFER_RE =
  /\b(your|the|that|this)\s+(offer|rate|fee|amount|price|quote)\b|\bas offered\b|\bthat'?s fine\b/;
const HEDGE_RE =
  /\b(not sure|unsure|maybe|perhaps|might|let me think|thinking about it|get back to you|depends|what (is|are) the|could you (tell|explain|share)|more details|which product|when is|\?$)/;
const NEGATED_ACCEPT_RE = /\b(not|isn'?t|don'?t|doesn'?t|no)\s+(ok|okay|fine|good|great|sure|happy|agree)\b/;

export function detectOutOfScope(text: string, context?: ReplyContext): OutOfScopeItem[] {
  const t = normaliseText(text);
  const items: OutOfScopeItem[] = [];
  if (EXCLUSIVITY_RE.test(t)) items.push("exclusivity");
  if (AD_RIGHTS_RE.test(t)) items.push("ad_usage_rights");
  if (asksToChangeDeliverables(text, context?.deliverables)) items.push("deliverables_change");
  return items;
}

function dealIntent(t: string, fee: number | null): DealIntent {
  const accept = ACCEPT_RE.test(t) && !NEGATED_ACCEPT_RE.test(t);
  const decline = DECLINE_RE.test(t) || STRONG_DECLINE_RE.test(t);
  if (fee === null && STRONG_DECLINE_RE.test(t)) return "DECLINE";
  if (fee !== null) {
    // "yes, happy at your offer" even though a past rate is mentioned -> accept current offer.
    if (accept && ACCEPT_OFFER_RE.test(t) && !/\b(but|however|instead|need|want|ask|charge|rate is)\b/.test(t)) {
      return "ACCEPT";
    }
    return "COUNTER";
  }
  if (decline && !accept) return "DECLINE";
  if (decline && accept) return "UNCLEAR";
  if (accept && !HEDGE_RE.test(t)) return "ACCEPT";
  return "UNCLEAR";
}

export function classifyFallback(text: string | null | undefined, context?: ReplyContext): Classification {
  const raw = text ?? "";
  if (isOptOut(raw)) return { intent: "OPT_OUT", fee: null, out_of_scope: [], deal_intent: null };
  const t = normaliseText(raw).trim();
  const fee = parseFee(raw);
  const out_of_scope = detectOutOfScope(raw, context);
  const deal = dealIntent(t, fee);
  // An "accept" with a fee that is the creator's own number is handled by the rules engine
  // (COUNTER at X equal to the offer is a plain acceptance).
  const finalFee = deal === "ACCEPT" && ACCEPT_OFFER_RE.test(t) ? null : fee;
  if (out_of_scope.length > 0) {
    return { intent: "OUT_OF_SCOPE", fee: finalFee, out_of_scope, deal_intent: deal };
  }
  return { intent: deal, fee: finalFee, out_of_scope: [], deal_intent: deal };
}
