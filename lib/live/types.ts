import type { ClassifierName, InviteState } from "../types";
import type { InviteContext } from "../emails";

export interface CampaignRow {
  id: string;
  name: string;
  created_at: Date;
  summary_sent_at: Date | null;
}

export interface LiveInvitation {
  id: string;
  campaign_id: string;
  sheet_order: number;
  invite_id: string;
  creator_email: string;
  ctx: InviteContext;
  state: InviteState;
  /** When we last sent an email that is waiting for the creator's reply. */
  waiting_since: Date | null;
  /** When the (single) reminder was sent. */
  reminded_at: Date | null;
  last_classifier: ClassifierName | "none";
  /** Optimistic-concurrency version. */
  version: number;
  updated_at: Date;
}

export interface InvitationPatch {
  state: InviteState;
  waiting_since: Date | null;
  reminded_at: Date | null;
  last_classifier: ClassifierName | "none";
}

export interface MessageRow {
  id: string;
  campaign_id: string;
  invitation_id: string | null;
  invite_id: string | null;
  direction: "in" | "out";
  kind: string;
  to_addr: string | null;
  from_addr: string | null;
  subject: string | null;
  body: string | null;
  sent: boolean;
  error: string | null;
  provider_id: string | null;
  meta: Record<string, unknown> | null;
  created_at: Date;
}

export type NewMessage = Omit<MessageRow, "id" | "created_at">;

export interface CampaignSummaryRow extends CampaignRow {
  total: number;
  counts: Record<string, number>;
}

/** Storage used by live mode. Postgres in production, in-memory in tests. */
export interface LiveStore {
  createCampaign(
    name: string,
    invitations: { sheet_order: number; ctx: InviteContext; state: InviteState; waiting_since: Date | null }[],
  ): Promise<{ campaign: CampaignRow; invitations: LiveInvitation[] }>;
  listCampaigns(): Promise<CampaignSummaryRow[]>;
  getCampaign(id: string): Promise<{ campaign: CampaignRow; invitations: LiveInvitation[]; messages: MessageRow[] } | null>;
  getInvitation(id: string): Promise<LiveInvitation | null>;
  /** Newest campaign first. */
  findInvitationsByInviteId(inviteId: string): Promise<LiveInvitation[]>;
  /** Newest campaign first. */
  findInvitationsByEmail(email: string): Promise<LiveInvitation[]>;
  /** Returns false if the row changed since `expectedVersion` was read. */
  updateInvitation(id: string, expectedVersion: number, patch: InvitationPatch): Promise<boolean>;
  addMessage(m: NewMessage): Promise<string>;
  updateMessage(id: string, patch: { sent: boolean; error: string | null; provider_id: string | null }): Promise<void>;
  /** True the first time a key is seen (idempotency for webhook retries). */
  claimInboundEvent(key: string): Promise<boolean>;
  releaseInboundEvent(key: string): Promise<void>;
  listActiveInvitations(): Promise<LiveInvitation[]>;
  listCampaignsAwaitingSummary(): Promise<CampaignRow[]>;
  /** Atomically marks the summary as sent iff every invitation is final and it wasn't sent before. */
  claimSummary(campaignId: string): Promise<boolean>;
  getCampaignInvitations(campaignId: string): Promise<LiveInvitation[]>;
}
