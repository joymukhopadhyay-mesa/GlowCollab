// Live mode orchestration: real emails, real replies (Resend inbound webhook), timed reminders (cron tick).
// The negotiation itself is lib/rules.ts, unchanged. This file only stores state and moves emails around.
import type { ClassifiedReply, OutgoingEmail, InviteResult, FinalStatus, ReplyContext } from "../types";
import { parseWorkbook } from "../parse";
import { validateWorkbook } from "../validate";
import { isFinal, startInvite, step, type StepResult } from "../rules";
import { rejectionEmail, summaryEmail, type InviteContext } from "../emails";
import { extractAddress, extractInviteId, stripQuoted } from "./inbound";
import type { InvitationPatch, LiveInvitation, LiveStore } from "./types";
import type { SendOneResult } from "../mailer";

export interface LiveDeps {
  store: LiveStore;
  classify: (text: string, context?: ReplyContext) => Promise<ClassifiedReply>;
  send: (email: OutgoingEmail, replyTo: string | null) => Promise<SendOneResult>;
  now: () => Date;
  inboundAddress: string | null;
  reminderAfterMin: number;
  noResponseAfterMin: number;
}

const CREATOR_KINDS = new Set(["offer", "reminder", "clarification", "counter", "confirmation", "polite_no", "holding"]);

function contextFor(
  inv: { invite_id: string; creator_id: string; campaign: string; deliverables: string; post_deadline: string; manager_email: string },
  creator: { name: string; email: string; standard_fee: number; max_fee: number },
): InviteContext {
  return {
    invite_id: inv.invite_id,
    campaign: inv.campaign,
    product: inv.campaign,
    deliverables: inv.deliverables,
    post_deadline: inv.post_deadline,
    manager_email: inv.manager_email,
    creator_id: inv.creator_id,
    creator_name: creator.name,
    creator_email: creator.email,
    standard_fee: creator.standard_fee,
    max_fee: creator.max_fee,
  };
}

/** Send emails one by one and log each to the message history. Respects do_not_email. */
async function sendAndLog(
  deps: LiveDeps,
  campaignId: string,
  inv: { id: string; invite_id: string; state?: { do_not_email: boolean } } | null,
  emails: OutgoingEmail[],
) {
  for (const e of emails) {
    if (inv?.state?.do_not_email && CREATOR_KINDS.has(e.kind)) continue; // never email an opted-out creator
    const replyTo = CREATOR_KINDS.has(e.kind) ? deps.inboundAddress : null;
    const id = await deps.store.addMessage({
      campaign_id: campaignId,
      invitation_id: inv?.id ?? null,
      invite_id: e.invite_id ?? inv?.invite_id ?? null,
      direction: "out",
      kind: e.kind,
      to_addr: e.to,
      from_addr: null,
      subject: e.subject,
      body: e.body,
      sent: false,
      error: null,
      provider_id: null,
      meta: replyTo ? { reply_to: replyTo } : null,
    });
    const res = await deps.send(e, replyTo);
    await deps.store.updateMessage(id, res);
  }
}

/** Apply a rules step with optimistic concurrency (re-reads and retries if the row changed). */
async function applyStep(
  deps: LiveDeps,
  inv: LiveInvitation,
  compute: (inv: LiveInvitation) => { result: StepResult; patch: InvitationPatch } | null,
): Promise<{ inv: LiveInvitation; result: StepResult } | null> {
  let current: LiveInvitation | null = inv;
  for (let attempt = 0; attempt < 4 && current; attempt++) {
    const out = compute(current);
    if (!out) return null;
    if (await deps.store.updateInvitation(current.id, current.version, out.patch)) {
      return { inv: { ...current, ...out.patch, version: current.version + 1 }, result: out.result };
    }
    current = await deps.store.getInvitation(current.id);
  }
  return null;
}

// ---------------------------------------------------------------- start

export interface StartResult {
  ok: boolean;
  errors: string[];
  campaign_id: string | null;
}

export async function startLiveCampaign(deps: LiveDeps, file: Uint8Array | null, name?: string): Promise<StartResult> {
  const validation = validateWorkbook(parseWorkbook(file));
  if (!validation.ok) {
    // All-or-nothing: nothing to creators; tell the manager(s). No campaign is stored.
    for (const m of validation.managerEmails) {
      const r = await deps.send(rejectionEmail(m, validation.errors), null);
      void r;
    }
    return { ok: false, errors: validation.errors, campaign_id: null };
  }
  const { creators, invitations } = validation.data;
  const now = deps.now();
  const prepared = invitations.map((inv, i) => {
    const ctx = contextFor(inv, creators.get(inv.creator_id)!);
    const { state, emails } = startInvite(ctx);
    return { sheet_order: i, ctx, state, waiting_since: now, emails };
  });
  const campaignName = (name ?? "").trim() || `${invitations[0]?.campaign || "Campaign"} · ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const { campaign, invitations: rows } = await deps.store.createCampaign(campaignName, prepared);
  for (let i = 0; i < rows.length; i++) await sendAndLog(deps, campaign.id, rows[i], prepared[i].emails);
  return { ok: true, errors: [], campaign_id: campaign.id };
}

// ---------------------------------------------------------------- summary

export async function maybeSendSummary(deps: LiveDeps, campaignId: string): Promise<boolean> {
  if (!(await deps.store.claimSummary(campaignId))) return false;
  const invs = await deps.store.getCampaignInvitations(campaignId);
  const byManager = new Map<string, { to: string; results: InviteResult[] }>();
  for (const inv of invs) {
    const key = inv.ctx.manager_email.toLowerCase();
    if (!byManager.has(key)) byManager.set(key, { to: inv.ctx.manager_email, results: [] });
    byManager.get(key)!.results.push({
      invite_id: inv.invite_id,
      status: inv.state.status as FinalStatus,
      fee: inv.state.status === "CONFIRMED" ? inv.state.final_fee : null,
      classifier: inv.last_classifier,
    });
  }
  for (const { to, results } of byManager.values()) await sendAndLog(deps, campaignId, null, [summaryEmail(to, results)]);
  return true;
}

// ---------------------------------------------------------------- inbound

export interface InboundEmail {
  /** Idempotency key (Resend email id). */
  eventKey: string;
  from: string;
  subject: string;
  text: string;
}

export interface InboundOutcome {
  status: "processed" | "duplicate" | "ignored";
  reason?: string;
  invite_id?: string;
  campaign_id?: string;
}

function pickInvitation(candidates: LiveInvitation[], sender: string) {
  const fromSender = candidates.filter((c) => c.creator_email.toLowerCase() === sender);
  return fromSender.find((c) => !isFinal(c.state.status)) ?? fromSender[0] ?? null;
}

export async function handleInboundEmail(deps: LiveDeps, email: InboundEmail): Promise<InboundOutcome> {
  if (!(await deps.store.claimInboundEvent(email.eventKey))) return { status: "duplicate" };
  try {
    const sender = extractAddress(email.from);
    const inviteId = extractInviteId(email.subject);
    let inv: LiveInvitation | null = null;
    if (inviteId) {
      const candidates = await deps.store.findInvitationsByInviteId(inviteId);
      if (candidates.length === 0) return { status: "ignored", reason: `no invitation ${inviteId}` };
      inv = pickInvitation(candidates, sender);
      if (!inv) return { status: "ignored", reason: `sender ${sender} is not the invited creator for ${inviteId}` };
    } else {
      inv = pickInvitation(await deps.store.findInvitationsByEmail(sender), sender);
      if (!inv) return { status: "ignored", reason: `no invite ID in subject and no invitation for ${sender}` };
    }

    const cleaned = stripQuoted(email.text);
    await deps.store.addMessage({
      campaign_id: inv.campaign_id,
      invitation_id: inv.id,
      invite_id: inv.invite_id,
      direction: "in",
      kind: "reply",
      to_addr: deps.inboundAddress,
      from_addr: sender,
      subject: email.subject,
      body: cleaned,
      sent: true,
      error: null,
      provider_id: email.eventKey,
      meta: null,
    });

    if (isFinal(inv.state.status) || inv.state.do_not_email) {
      return { status: "ignored", reason: `invitation already ${inv.state.status}`, invite_id: inv.invite_id, campaign_id: inv.campaign_id };
    }

    // Empty after stripping (e.g. only quoted text) counts as an unclear reply.
    const classification = await deps.classify(cleaned || "(empty reply)", { deliverables: inv.ctx.deliverables });
    const now = deps.now();
    const applied = await applyStep(deps, inv, (cur) => {
      if (isFinal(cur.state.status)) return null;
      const result = step(cur.state, { type: "reply", text: cleaned, classification }, cur.ctx);
      return {
        result,
        patch: {
          state: result.state,
          waiting_since: isFinal(result.state.status) ? null : now,
          reminded_at: cur.reminded_at,
          last_classifier: classification.classifier,
        },
      };
    });
    if (!applied) return { status: "ignored", reason: "invitation changed concurrently", invite_id: inv.invite_id };

    await sendAndLog(deps, inv.campaign_id, applied.inv, applied.result.emails);
    await maybeSendSummary(deps, inv.campaign_id);
    return { status: "processed", invite_id: inv.invite_id, campaign_id: inv.campaign_id };
  } catch (err) {
    await deps.store.releaseInboundEvent(email.eventKey); // allow the webhook retry to process it
    throw err;
  }
}

// ---------------------------------------------------------------- tick

export type TickAction = "remind" | "no_response" | "wait";

/**
 * Timing rule (pure). After an email that waits for a reply (offer, counter, clarification, reminder):
 *  - no reminder used yet and REMINDER_AFTER_MIN passed  -> send the one reminder
 *  - reminder already used and NO_RESPONSE_AFTER_MIN passed since waiting started
 *    (and at least the same gap since the reminder)       -> NO_RESPONSE
 */
export function decideTick(
  inv: Pick<LiveInvitation, "state" | "waiting_since" | "reminded_at">,
  now: Date,
  reminderAfterMin: number,
  noResponseAfterMin: number,
): TickAction {
  if (isFinal(inv.state.status) || !inv.waiting_since) return "wait";
  const min = 60_000;
  const waited = now.getTime() - inv.waiting_since.getTime();
  if (!inv.state.reminder_sent) return waited >= reminderAfterMin * min ? "remind" : "wait";
  const dueFromWait = inv.waiting_since.getTime() + noResponseAfterMin * min;
  const dueFromReminder = inv.reminded_at ? inv.reminded_at.getTime() + (noResponseAfterMin - reminderAfterMin) * min : 0;
  return now.getTime() >= Math.max(dueFromWait, dueFromReminder) ? "no_response" : "wait";
}

export interface TickResult {
  checked: number;
  reminders: number;
  no_response: number;
  summaries: number;
}

export async function runTick(deps: LiveDeps): Promise<TickResult> {
  const now = deps.now();
  const out: TickResult = { checked: 0, reminders: 0, no_response: 0, summaries: 0 };
  for (const inv of await deps.store.listActiveInvitations()) {
    out.checked++;
    const action = decideTick(inv, now, deps.reminderAfterMin, deps.noResponseAfterMin);
    if (action === "wait") continue;
    const applied = await applyStep(deps, inv, (cur) => {
      if (decideTick(cur, now, deps.reminderAfterMin, deps.noResponseAfterMin) !== action) return null;
      const result = step(cur.state, { type: "no_reply" }, cur.ctx);
      return {
        result,
        patch: {
          state: result.state,
          waiting_since: isFinal(result.state.status) ? null : cur.waiting_since,
          reminded_at: action === "remind" ? now : cur.reminded_at,
          last_classifier: cur.last_classifier,
        },
      };
    });
    if (!applied) continue;
    if (action === "remind") out.reminders++;
    else out.no_response++;
    await sendAndLog(deps, inv.campaign_id, applied.inv, applied.result.emails);
  }
  for (const c of await deps.store.listCampaignsAwaitingSummary()) {
    if (await maybeSendSummary(deps, c.id)) out.summaries++;
  }
  return out;
}
