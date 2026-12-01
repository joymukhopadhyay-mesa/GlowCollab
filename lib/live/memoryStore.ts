// In-memory LiveStore with the same semantics as PgStore. Used by tests (and handy for local experiments).
import { randomUUID } from "node:crypto";
import type { CampaignRow, CampaignSummaryRow, InvitationPatch, LiveInvitation, LiveStore, MessageRow, NewMessage } from "./types";

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements LiveStore {
  campaigns: CampaignRow[] = [];
  invitations: LiveInvitation[] = [];
  messages: MessageRow[] = [];
  events = new Set<string>();
  private seq = 0;
  /** Monotonic counter so "newest campaign first" is stable even within the same millisecond. */
  private order = new Map<string, number>();

  async createCampaign(name: string, invitations: Parameters<LiveStore["createCampaign"]>[1]) {
    const campaign: CampaignRow = { id: randomUUID(), name, created_at: new Date(), summary_sent_at: null };
    this.campaigns.push(campaign);
    this.order.set(campaign.id, this.order.size);
    const rows = invitations.map((inv) => {
      const row: LiveInvitation = {
        id: randomUUID(),
        campaign_id: campaign.id,
        sheet_order: inv.sheet_order,
        invite_id: inv.ctx.invite_id,
        creator_email: inv.ctx.creator_email,
        ctx: clone(inv.ctx),
        state: clone(inv.state),
        waiting_since: inv.waiting_since,
        reminded_at: null,
        last_classifier: "none",
        version: 0,
        updated_at: new Date(),
      };
      this.invitations.push(row);
      return clone(row);
    });
    return { campaign: clone(campaign), invitations: rows };
  }

  private newestFirst(list: LiveInvitation[]) {
    return list
      .slice()
      .sort((a, b) => (this.order.get(b.campaign_id) ?? 0) - (this.order.get(a.campaign_id) ?? 0))
      .map(clone);
  }

  async listCampaigns(): Promise<CampaignSummaryRow[]> {
    return this.campaigns
      .slice()
      .reverse()
      .map((c) => {
        const mine = this.invitations.filter((i) => i.campaign_id === c.id);
        const counts: Record<string, number> = {};
        for (const i of mine) counts[i.state.status] = (counts[i.state.status] ?? 0) + 1;
        return { ...clone(c), total: mine.length, counts };
      });
  }

  async getCampaign(id: string) {
    const c = this.campaigns.find((x) => x.id === id);
    if (!c) return null;
    return {
      campaign: clone(c),
      invitations: this.invitations.filter((i) => i.campaign_id === id).sort((a, b) => a.sheet_order - b.sheet_order).map(clone),
      messages: this.messages.filter((m) => m.campaign_id === id).map(clone),
    };
  }

  async getInvitation(id: string) {
    const r = this.invitations.find((i) => i.id === id);
    return r ? clone(r) : null;
  }

  async findInvitationsByInviteId(inviteId: string) {
    return this.newestFirst(this.invitations.filter((i) => i.invite_id.toUpperCase() === inviteId.toUpperCase()));
  }

  async findInvitationsByEmail(email: string) {
    return this.newestFirst(this.invitations.filter((i) => i.creator_email.toLowerCase() === email.toLowerCase()));
  }

  async updateInvitation(id: string, expectedVersion: number, p: InvitationPatch) {
    const r = this.invitations.find((i) => i.id === id);
    if (!r || r.version !== expectedVersion) return false;
    Object.assign(r, clone(p), { version: r.version + 1, updated_at: new Date() });
    return true;
  }

  async addMessage(m: NewMessage) {
    const id = String(++this.seq);
    this.messages.push({ ...clone(m), id, created_at: new Date() });
    return id;
  }

  async updateMessage(id: string, p: { sent: boolean; error: string | null; provider_id: string | null }) {
    const m = this.messages.find((x) => x.id === id);
    if (m) Object.assign(m, p);
  }

  async claimInboundEvent(key: string) {
    if (this.events.has(key)) return false;
    this.events.add(key);
    return true;
  }

  async releaseInboundEvent(key: string) {
    this.events.delete(key);
  }

  async listActiveInvitations() {
    return this.invitations.filter((i) => i.state.status === "AWAITING_REPLY").map(clone);
  }

  async listCampaignsAwaitingSummary() {
    return this.campaigns.filter((c) => !c.summary_sent_at).map(clone);
  }

  async claimSummary(campaignId: string) {
    const c = this.campaigns.find((x) => x.id === campaignId);
    if (!c || c.summary_sent_at) return false;
    const mine = this.invitations.filter((i) => i.campaign_id === campaignId);
    if (mine.length === 0 || mine.some((i) => i.state.status === "AWAITING_REPLY")) return false;
    c.summary_sent_at = new Date();
    return true;
  }

  async getCampaignInvitations(campaignId: string) {
    return this.invitations
      .filter((i) => i.campaign_id === campaignId)
      .sort((a, b) => a.sheet_order - b.sheet_order)
      .map(clone);
  }
}
