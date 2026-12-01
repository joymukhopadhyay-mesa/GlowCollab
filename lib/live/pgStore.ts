// Postgres implementation of LiveStore (Neon / Supabase via DATABASE_URL).
import postgres from "postgres";
import type { CampaignRow, CampaignSummaryRow, InvitationPatch, LiveInvitation, LiveStore, MessageRow, NewMessage } from "./types";

type Sql = ReturnType<typeof postgres>;

let sqlSingleton: Sql | null = null;
let sqlUrl: string | null = null;
let schemaReady: Promise<void> | null = null;

/** postgres.js handles sslmode itself; channel_binding is not a postgres.js option, so drop it. */
function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete("channel_binding");
    return u.toString();
  } catch {
    return url;
  }
}

export function getSql(url: string): Sql {
  if (!sqlSingleton || sqlUrl !== url) {
    sqlSingleton = postgres(cleanUrl(url), {
      prepare: false, // required behind PgBouncer-style poolers (Neon -pooler, Supabase pooler)
      max: 3,
      idle_timeout: 20,
      connect_timeout: 10,
      onnotice: () => undefined,
    });
    sqlUrl = url;
    schemaReady = null;
  }
  return sqlSingleton;
}

export const SCHEMA_SQL = [
  `create table if not exists campaigns (
     id uuid primary key default gen_random_uuid(),
     name text not null,
     created_at timestamptz not null default now(),
     summary_sent_at timestamptz
   )`,
  `create table if not exists invitations (
     id uuid primary key default gen_random_uuid(),
     campaign_id uuid not null references campaigns(id) on delete cascade,
     sheet_order int not null,
     invite_id text not null,
     creator_email text not null,
     ctx jsonb not null,
     state jsonb not null,
     status text not null,
     waiting_since timestamptz,
     reminded_at timestamptz,
     last_classifier text not null default 'none',
     version int not null default 0,
     updated_at timestamptz not null default now()
   )`,
  `create index if not exists invitations_invite_id_idx on invitations (upper(invite_id))`,
  `create index if not exists invitations_email_idx on invitations (lower(creator_email))`,
  `create index if not exists invitations_status_idx on invitations (status)`,
  `create table if not exists messages (
     id bigserial primary key,
     campaign_id uuid not null references campaigns(id) on delete cascade,
     invitation_id uuid references invitations(id) on delete cascade,
     invite_id text,
     direction text not null,
     kind text not null,
     to_addr text,
     from_addr text,
     subject text,
     body text,
     sent boolean not null default false,
     error text,
     provider_id text,
     meta jsonb,
     created_at timestamptz not null default now()
   )`,
  `create index if not exists messages_campaign_idx on messages (campaign_id, created_at)`,
  `create table if not exists inbound_events (
     event_key text primary key,
     received_at timestamptz not null default now()
   )`,
];

export async function ensureSchema(sql: Sql): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const stmt of SCHEMA_SQL) await sql.unsafe(stmt);
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

function toInvitation(r: any): LiveInvitation {
  return {
    id: r.id,
    campaign_id: r.campaign_id,
    sheet_order: r.sheet_order,
    invite_id: r.invite_id,
    creator_email: r.creator_email,
    ctx: r.ctx,
    state: r.state,
    waiting_since: r.waiting_since ? new Date(r.waiting_since) : null,
    reminded_at: r.reminded_at ? new Date(r.reminded_at) : null,
    last_classifier: r.last_classifier,
    version: r.version,
    updated_at: new Date(r.updated_at),
  };
}

function toCampaign(r: any): CampaignRow {
  return {
    id: r.id,
    name: r.name,
    created_at: new Date(r.created_at),
    summary_sent_at: r.summary_sent_at ? new Date(r.summary_sent_at) : null,
  };
}

function toMessage(r: any): MessageRow {
  return { ...r, id: String(r.id), created_at: new Date(r.created_at) };
}

export class PgStore implements LiveStore {
  constructor(private sql: Sql) {}

  static async connect(url: string): Promise<PgStore> {
    const sql = getSql(url);
    await ensureSchema(sql);
    return new PgStore(sql);
  }

  async createCampaign(name: string, invitations: Parameters<LiveStore["createCampaign"]>[1]) {
    return this.sql.begin(async (tx: any) => {
      const [c] = await tx`insert into campaigns (name) values (${name}) returning *`;
      const rows: LiveInvitation[] = [];
      for (const inv of invitations) {
        const [r] = await tx`
          insert into invitations (campaign_id, sheet_order, invite_id, creator_email, ctx, state, status, waiting_since)
          values (${c.id}, ${inv.sheet_order}, ${inv.ctx.invite_id}, ${inv.ctx.creator_email},
                  ${tx.json(inv.ctx)}, ${tx.json(inv.state)}, ${inv.state.status}, ${inv.waiting_since})
          returning *`;
        rows.push(toInvitation(r));
      }
      return { campaign: toCampaign(c), invitations: rows };
    }) as Promise<{ campaign: CampaignRow; invitations: LiveInvitation[] }>;
  }

  async listCampaigns(): Promise<CampaignSummaryRow[]> {
    const campaigns = await this.sql`select * from campaigns order by created_at desc limit 100`;
    const counts = await this.sql`select campaign_id, status, count(*)::int as n from invitations group by 1, 2`;
    return campaigns.map((c: any) => {
      const mine = counts.filter((x: any) => x.campaign_id === c.id);
      const byStatus: Record<string, number> = {};
      for (const x of mine as any[]) byStatus[x.status] = x.n;
      return { ...toCampaign(c), total: mine.reduce((a: number, x: any) => a + x.n, 0), counts: byStatus };
    });
  }

  async getCampaign(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [c] = await this.sql`select * from campaigns where id = ${id}`;
    if (!c) return null;
    const invs = await this.sql`select * from invitations where campaign_id = ${id} order by sheet_order`;
    const msgs = await this.sql`select * from messages where campaign_id = ${id} order by created_at, id`;
    return { campaign: toCampaign(c), invitations: invs.map(toInvitation), messages: msgs.map(toMessage) };
  }

  async getInvitation(id: string) {
    const [r] = await this.sql`select * from invitations where id = ${id}`;
    return r ? toInvitation(r) : null;
  }

  async findInvitationsByInviteId(inviteId: string) {
    const rows = await this.sql`
      select i.* from invitations i join campaigns c on c.id = i.campaign_id
      where upper(i.invite_id) = upper(${inviteId}) order by c.created_at desc limit 20`;
    return rows.map(toInvitation);
  }

  async findInvitationsByEmail(email: string) {
    const rows = await this.sql`
      select i.* from invitations i join campaigns c on c.id = i.campaign_id
      where lower(i.creator_email) = lower(${email}) order by c.created_at desc limit 20`;
    return rows.map(toInvitation);
  }

  async updateInvitation(id: string, expectedVersion: number, p: InvitationPatch) {
    const rows = await this.sql`
      update invitations set
        state = ${this.sql.json(p.state as any)}, status = ${p.state.status},
        waiting_since = ${p.waiting_since}, reminded_at = ${p.reminded_at},
        last_classifier = ${p.last_classifier}, version = version + 1, updated_at = now()
      where id = ${id} and version = ${expectedVersion}
      returning id`;
    return rows.length === 1;
  }

  async addMessage(m: NewMessage) {
    const [r] = await this.sql`
      insert into messages (campaign_id, invitation_id, invite_id, direction, kind, to_addr, from_addr, subject, body, sent, error, provider_id, meta)
      values (${m.campaign_id}, ${m.invitation_id}, ${m.invite_id}, ${m.direction}, ${m.kind}, ${m.to_addr}, ${m.from_addr},
              ${m.subject}, ${m.body}, ${m.sent}, ${m.error}, ${m.provider_id}, ${m.meta ? this.sql.json(m.meta as any) : null})
      returning id`;
    return String(r.id);
  }

  async updateMessage(id: string, p: { sent: boolean; error: string | null; provider_id: string | null }) {
    await this.sql`update messages set sent = ${p.sent}, error = ${p.error}, provider_id = ${p.provider_id} where id = ${id}`;
  }

  async claimInboundEvent(key: string) {
    const rows = await this.sql`insert into inbound_events (event_key) values (${key}) on conflict do nothing returning event_key`;
    return rows.length === 1;
  }

  async releaseInboundEvent(key: string) {
    await this.sql`delete from inbound_events where event_key = ${key}`;
  }

  async listActiveInvitations() {
    const rows = await this.sql`select * from invitations where status = 'AWAITING_REPLY' order by campaign_id, sheet_order`;
    return rows.map(toInvitation);
  }

  async listCampaignsAwaitingSummary() {
    const rows = await this.sql`select * from campaigns where summary_sent_at is null order by created_at`;
    return rows.map(toCampaign);
  }

  async claimSummary(campaignId: string) {
    const rows = await this.sql`
      update campaigns c set summary_sent_at = now()
      where c.id = ${campaignId} and c.summary_sent_at is null
        and exists (select 1 from invitations i where i.campaign_id = c.id)
        and not exists (select 1 from invitations i where i.campaign_id = c.id and i.status = 'AWAITING_REPLY')
      returning c.id`;
    return rows.length === 1;
  }

  async getCampaignInvitations(campaignId: string) {
    const rows = await this.sql`select * from invitations where campaign_id = ${campaignId} order by sheet_order`;
    return rows.map(toInvitation);
  }
}
