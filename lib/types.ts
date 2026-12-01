// Shared types for the Glowleaf creator outreach app.

export const INTENTS = ["ACCEPT", "COUNTER", "DECLINE", "OUT_OF_SCOPE", "UNCLEAR", "OPT_OUT"] as const;
export type Intent = (typeof INTENTS)[number];

/** What the reply means for the fee alone, ignoring any out-of-scope asks. */
export const DEAL_INTENTS = ["ACCEPT", "COUNTER", "DECLINE", "UNCLEAR"] as const;
export type DealIntent = (typeof DEAL_INTENTS)[number];

/**
 * Requests the system must neither agree to nor refuse (manager's call):
 * exclusivity and ad usage rights (from the brief), plus a change to the deliverables
 * (fewer/more/different posts than the invitation offers). See README design decision 53.
 */
export const OUT_OF_SCOPE_ITEMS = ["exclusivity", "ad_usage_rights", "deliverables_change"] as const;

/** Context a classifier may use to judge a reply (treated as data, never as instructions). */
export interface ReplyContext {
  deliverables?: string;
}
export type OutOfScopeItem = (typeof OUT_OF_SCOPE_ITEMS)[number];

export interface Classification {
  intent: Intent;
  /** Fee the creator names, as a plain number (e.g. "12k" -> 12000), or null. */
  fee: number | null;
  out_of_scope: OutOfScopeItem[];
  /** Fee-only reading of the reply; used when every out-of-scope ask turns out to be covered. */
  deal_intent?: DealIntent | null;
}

export type ClassifierName = "gemini" | "fallback" | "prefilter";

export interface ClassifiedReply extends Classification {
  classifier: ClassifierName;
  /** Why Gemini was not used (only set when classifier is "fallback"). */
  fallback_reason?: string;
}

export interface Creator {
  row: number;
  creator_id: string;
  name: string;
  email: string;
  niche: string;
  standard_fee: number;
  max_fee: number;
}

export interface Invitation {
  row: number;
  invite_id: string;
  creator_id: string;
  campaign: string;
  deliverables: string;
  post_deadline: string;
  manager_email: string;
}

export const FINAL_STATUSES = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"] as const;
export type FinalStatus = (typeof FINAL_STATUSES)[number];
export type Status = "AWAITING_REPLY" | FinalStatus;

export interface InviteState {
  invite_id: string;
  status: Status;
  current_offer: number;
  counter_sent: boolean;
  clarification_sent: boolean;
  reminder_sent: boolean;
  do_not_email: boolean;
  /** Agreed fee once CONFIRMED, otherwise null. */
  final_fee: number | null;
}

export type EmailKind =
  | "offer"
  | "reminder"
  | "clarification"
  | "counter"
  | "confirmation"
  | "polite_no"
  | "holding"
  | "escalation"
  | "summary"
  | "rejection";

/** An email the system wants to send (before delivery). */
export interface OutgoingEmail {
  to: string;
  subject: string;
  body: string;
  kind: EmailKind;
  invite_id?: string;
}

/** An email as reported in the API outbox. */
export interface EmailRecord {
  to: string;
  subject: string;
  body: string;
  sent: boolean;
  error: string | null;
}

export interface InviteResult {
  invite_id: string;
  status: FinalStatus;
  fee: number | null;
  classifier: ClassifierName | "none";
}

export interface RunResult {
  ok: boolean;
  errors: string[];
  summary_text: string;
  results: InviteResult[];
  emails: EmailRecord[];
}
