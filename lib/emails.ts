// Every email the system sends, built from fixed templates. No AI here.
import type { InviteResult, OutgoingEmail, OutOfScopeItem } from "./types";

export interface InviteContext {
  invite_id: string;
  campaign: string;
  /** The template has no separate product column, so the campaign name doubles as the product. */
  product: string;
  deliverables: string;
  post_deadline: string;
  manager_email: string;
  creator_id: string;
  creator_name: string;
  creator_email: string;
  standard_fee: number;
  max_fee: number;
}

export const SIGNATURE = "Thanks,\nGlowleaf Partnerships";

/** ₹ with Indian digit grouping, e.g. 120000 -> "₹1,20,000". Deterministic (no locale data needed). */
export function money(n: number): string {
  const s = String(Math.round(n));
  if (s.length <= 3) return `₹${s}`;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `₹${rest},${last3}`;
}

function hi(ctx: InviteContext): string {
  return `Hi ${ctx.creator_name || "there"},`;
}

function tag(ctx: InviteContext): string {
  return `[${ctx.invite_id}]`;
}

function campaignName(ctx: InviteContext): string {
  return ctx.campaign || "Glowleaf campaign";
}

function details(ctx: InviteContext, fee: number): string {
  return [
    `Campaign: ${campaignName(ctx)}`,
    `Product: ${ctx.product || campaignName(ctx)}`,
    `Deliverables: ${ctx.deliverables || "to be confirmed"}`,
    `Posting deadline: ${ctx.post_deadline || "to be confirmed"}`,
    `Fee: ${money(fee)}`,
  ].join("\n");
}

function toCreator(ctx: InviteContext, kind: OutgoingEmail["kind"], subjectRest: string, body: string): OutgoingEmail {
  return { to: ctx.creator_email, subject: `${tag(ctx)} ${subjectRest}`, body, kind, invite_id: ctx.invite_id };
}

export function offerEmail(ctx: InviteContext, fee: number): OutgoingEmail {
  return toCreator(
    ctx,
    "offer",
    `${campaignName(ctx)}: collaboration offer`,
    `${hi(ctx)}\n\nGlowleaf would love to collaborate with you on our ${campaignName(ctx)} campaign. Here are the details:\n\n${details(ctx, fee)}\n\nPlease reply to this email to let us know whether this works for you.\n\n${SIGNATURE}`,
  );
}

export function reminderEmail(ctx: InviteContext, fee: number): OutgoingEmail {
  return toCreator(
    ctx,
    "reminder",
    `${campaignName(ctx)}: reminder about our offer`,
    `${hi(ctx)}\n\nJust a friendly reminder about our collaboration offer for ${campaignName(ctx)}:\n\n${details(ctx, fee)}\n\nCould you reply to let us know whether you'd like to go ahead?\n\n${SIGNATURE}`,
  );
}

export function clarificationEmail(ctx: InviteContext, fee: number): OutgoingEmail {
  return toCreator(
    ctx,
    "clarification",
    `${campaignName(ctx)}: quick clarification`,
    `${hi(ctx)}\n\nThanks for your reply. We weren't quite sure what you meant, so could you confirm clearly whether you accept our offer of ${money(fee)} for ${ctx.deliverables || "the deliverables"} by ${ctx.post_deadline || "the posting deadline"}? If you'd like a different fee, please tell us the exact amount.\n\n${SIGNATURE}`,
  );
}

export function counterEmail(ctx: InviteContext, fee: number): OutgoingEmail {
  return toCreator(
    ctx,
    "counter",
    `${campaignName(ctx)}: revised offer`,
    `${hi(ctx)}\n\nThank you for coming back to us. The highest fee we can offer for this collaboration is ${money(fee)}.\n\n${details(ctx, fee)}\n\nPlease reply to let us know if you're happy to go ahead at ${money(fee)}.\n\n${SIGNATURE}`,
  );
}

export function confirmationEmail(ctx: InviteContext, fee: number): OutgoingEmail {
  return toCreator(
    ctx,
    "confirmation",
    `${campaignName(ctx)}: collaboration confirmed`,
    `${hi(ctx)}\n\nWonderful, we're confirmed! Here is a summary of what we agreed:\n\n${details(ctx, fee)}\n\nWe'll be in touch with the product and next steps shortly.\n\n${SIGNATURE}`,
  );
}

/** Sent when the creator still asks for more than the approved maximum after our one counter. */
export function politeNoEmail(ctx: InviteContext): OutgoingEmail {
  return toCreator(
    ctx,
    "polite_no",
    `${campaignName(ctx)}: thank you`,
    `${hi(ctx)}\n\nThanks so much for your reply. Our budget for this campaign tops out at ${money(ctx.max_fee)}, so we'll have to pass this time.\n\nWe hope to collaborate on something soon.\n\nBest,\nTeam Glowleaf`,
  );
}

export function holdingEmail(ctx: InviteContext): OutgoingEmail {
  return toCreator(
    ctx,
    "holding",
    `${campaignName(ctx)}: we'll get back to you`,
    `${hi(ctx)}\n\nThanks for your reply. We've passed your message to our brand manager, who will get back to you. Nothing is agreed or ruled out yet.\n\n${SIGNATURE}`,
  );
}

const ITEM_LABEL: Record<OutOfScopeItem, string> = {
  exclusivity: "exclusivity",
  ad_usage_rights: "ad usage rights",
  deliverables_change: "a change to the deliverables",
};

export function escalationEmail(
  ctx: InviteContext,
  replyText: string,
  items: OutOfScopeItem[],
  fee: number | null,
  currentOffer: number,
): OutgoingEmail {
  const asked = items.length ? items.map((i) => ITEM_LABEL[i]).join(" and ") : "terms not covered by the brief";
  const quoted = replyText
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");
  return {
    to: ctx.manager_email,
    subject: `ESCALATION [${ctx.invite_id}]`,
    kind: "escalation",
    invite_id: ctx.invite_id,
    body: [
      `Invitation ${ctx.invite_id} needs your decision.`,
      ``,
      `Creator: ${ctx.creator_name || ctx.creator_id} (${ctx.creator_id}, ${ctx.creator_email})`,
      `Campaign: ${campaignName(ctx)}`,
      `Deliverables in the brief: ${ctx.deliverables || "(none listed)"}`,
      `Requested: ${asked}`,
      `Fee mentioned by the creator: ${fee === null ? "none" : money(fee)}`,
      `Current offer: ${money(currentOffer)} (standard ${money(ctx.standard_fee)}, approved maximum ${money(ctx.max_fee)})`,
      ``,
      `The creator wrote:`,
      quoted,
      ``,
      `We have neither agreed nor refused. The creator was told you will get back to them.`,
      `This invitation is marked ESCALATED and no further automatic emails will be sent for it.`,
    ].join("\n"),
  };
}

export const SUMMARY_SUBJECT = "Creator outreach summary";
export const REJECTION_SUBJECT = "Creator outreach: file rejected";

/** One summary line, exactly: "INV-001 | CONFIRMED | 12000" or "INV-002 | DECLINED | -". */
export function summaryLine(r: Pick<InviteResult, "invite_id" | "status" | "fee">): string {
  const fee = r.status === "CONFIRMED" && typeof r.fee === "number" ? String(Math.round(r.fee)) : "-";
  return `${r.invite_id} | ${r.status} | ${fee}`;
}

export function summaryText(results: Pick<InviteResult, "invite_id" | "status" | "fee">[]): string {
  return results.map(summaryLine).join("\n");
}

export function summaryEmail(to: string, results: Pick<InviteResult, "invite_id" | "status" | "fee">[]): OutgoingEmail {
  return { to, subject: SUMMARY_SUBJECT, body: summaryText(results), kind: "summary" };
}

export function rejectionEmail(to: string, errors: string[]): OutgoingEmail {
  return {
    to,
    subject: REJECTION_SUBJECT,
    kind: "rejection",
    body: [
      `The creator roster you uploaded was rejected, so no emails were sent to creators.`,
      ``,
      `Please fix the following and upload the file again:`,
      ...errors.map((e) => `- ${e}`),
    ].join("\n"),
  };
}
