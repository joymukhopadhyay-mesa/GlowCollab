// Deterministic negotiation state machine. NO AI here.
// Precedence for each reply: OPT_OUT > OUT_OF_SCOPE > fee logic.
import type { Classification, DealIntent, InviteState, OutgoingEmail, OutOfScopeItem, Status } from "./types";
import {
  clarificationEmail,
  confirmationEmail,
  counterEmail,
  escalationEmail,
  holdingEmail,
  offerEmail,
  politeNoEmail,
  reminderEmail,
  type InviteContext,
} from "./emails";

export type RuleEvent = { type: "reply"; text: string; classification: Classification } | { type: "no_reply" };

export interface StepResult {
  state: InviteState;
  emails: OutgoingEmail[];
}

export function isFinal(status: Status): boolean {
  return status !== "AWAITING_REPLY";
}

const COVERED: Partial<Record<OutOfScopeItem, RegExp>> = {
  exclusivity: /exclusiv/i,
  ad_usage_rights:
    /usage\s+rights?|\bads?\s*(usage|rights?)\b|\bad[\s-]?rights?\b|paid\s+(ads?|media|usage)|whitelist|spark\s+ads?|\bboost|\b(use|used|reuse|re-use|repurpose[sd]?)\b[^.;]{0,30}\b(ads?|advertis\w*)\b/i,
};

/**
 * True if the invitation's deliverables already mention this item (so it is in scope).
 * A request to change the deliverables is never "covered": the deliverables are what is being changed.
 */
export function coveredByDeliverables(item: OutOfScopeItem, deliverables: string): boolean {
  const re = COVERED[item];
  return re ? re.test(deliverables ?? "") : false;
}

/** Rule 1: the first email offers the standard fee. */
export function startInvite(ctx: InviteContext): StepResult {
  const state: InviteState = {
    invite_id: ctx.invite_id,
    status: "AWAITING_REPLY",
    current_offer: ctx.standard_fee,
    counter_sent: false,
    clarification_sent: false,
    reminder_sent: false,
    do_not_email: false,
    final_fee: null,
  };
  return { state, emails: [offerEmail(ctx, ctx.standard_fee)] };
}

function confirm(state: InviteState, ctx: InviteContext, fee: number): StepResult {
  const agreed = Math.round(fee);
  return {
    state: { ...state, status: "CONFIRMED", final_fee: agreed, current_offer: agreed },
    emails: [confirmationEmail(ctx, agreed)],
  };
}

function handleFee(state: InviteState, ctx: InviteContext, intent: DealIntent, fee: number | null): StepResult {
  // "Yes" with a different fee named is a counter at that fee.
  if (intent === "ACCEPT" && fee !== null && Math.round(fee) !== Math.round(state.current_offer)) intent = "COUNTER";
  // A counter with no number is not a clear yes to a specific fee.
  if (intent === "COUNTER" && fee === null) intent = "UNCLEAR";

  switch (intent) {
    case "ACCEPT":
      return confirm(state, ctx, state.current_offer); // rule 5
    case "COUNTER": {
      const x = fee as number;
      if (x <= ctx.max_fee) return confirm(state, ctx, x); // rule 6a
      if (!state.counter_sent) {
        // rule 6b: one counter at exactly max_fee
        return {
          state: { ...state, current_offer: ctx.max_fee, counter_sent: true },
          emails: [counterEmail(ctx, ctx.max_fee)],
        };
      }
      // rule 6c: still above max after our counter -> polite no
      return { state: { ...state, status: "DECLINED" }, emails: [politeNoEmail(ctx)] };
    }
    case "DECLINE":
      return { state: { ...state, status: "DECLINED" }, emails: [] }; // rule 7
    case "UNCLEAR":
    default:
      if (!state.clarification_sent) {
        // rule 8: ask once
        return {
          state: { ...state, clarification_sent: true },
          emails: [clarificationEmail(ctx, state.current_offer)],
        };
      }
      return { state: { ...state, status: "DECLINED" }, emails: [] };
  }
}

/** Advance one invitation by one event. Pure: returns a new state plus the emails to send. */
export function step(state: InviteState, event: RuleEvent, ctx: InviteContext): StepResult {
  if (isFinal(state.status)) return { state, emails: [] };

  if (event.type === "no_reply") {
    // rule 9
    if (state.do_not_email) return { state: { ...state, status: "NO_RESPONSE" }, emails: [] };
    if (!state.reminder_sent) {
      return { state: { ...state, reminder_sent: true }, emails: [reminderEmail(ctx, state.current_offer)] };
    }
    return { state: { ...state, status: "NO_RESPONSE" }, emails: [] };
  }

  const c = event.classification;

  // rule 3: OPT_OUT beats everything. Nothing more is ever sent to this creator.
  if (c.intent === "OPT_OUT") {
    return { state: { ...state, status: "DECLINED", do_not_email: true }, emails: [] };
  }

  // rule 4: OUT_OF_SCOPE (only items NOT already in this invite's deliverables).
  const asked = c.out_of_scope ?? [];
  const uncovered = asked.filter((i) => !coveredByDeliverables(i, ctx.deliverables));
  const unspecifiedOutOfScope = c.intent === "OUT_OF_SCOPE" && asked.length === 0;
  if (uncovered.length > 0 || unspecifiedOutOfScope) {
    return {
      state: { ...state, status: "ESCALATED" },
      emails: [escalationEmail(ctx, event.text, uncovered, c.fee, state.current_offer), holdingEmail(ctx)],
    };
  }

  // Everything raised is already covered by the deliverables: carry on with fee logic.
  const intent: DealIntent =
    c.intent === "OUT_OF_SCOPE" ? (c.deal_intent ?? (c.fee !== null ? "COUNTER" : "UNCLEAR")) : c.intent;
  return handleFee(state, ctx, intent, c.fee);
}
