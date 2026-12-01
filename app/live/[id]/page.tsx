"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronDown, Clock, Mail, RefreshCw } from "lucide-react";
import { HeroStats, StatusPill, TopBar, formatINR } from "../../components/ui";

interface Inv {
  id: string;
  invite_id: string;
  creator_email: string;
  ctx: { creator_name: string; creator_id: string; campaign: string; deliverables: string; post_deadline: string; standard_fee: number; max_fee: number; manager_email: string };
  state: { status: string; current_offer: number; counter_sent: boolean; clarification_sent: boolean; reminder_sent: boolean; do_not_email: boolean; final_fee: number | null };
  waiting_since: string | null;
  reminded_at: string | null;
  last_classifier: string;
}

interface Msg {
  id: string;
  invitation_id: string | null;
  direction: "in" | "out";
  kind: string;
  to_addr: string | null;
  from_addr: string | null;
  subject: string | null;
  body: string | null;
  sent: boolean;
  error: string | null;
  created_at: string;
}

interface Detail {
  ok: boolean;
  errors: string[];
  campaign: { id: string; name: string; created_at: string; summary_sent_at: string | null };
  invitations: Inv[];
  messages: Msg[];
  timing: { reminder_after_min: number; no_response_after_min: number };
}

function nextAction(inv: Inv, t: Detail["timing"]): string | null {
  if (inv.state.status !== "AWAITING_REPLY" || !inv.waiting_since) return null;
  const w = new Date(inv.waiting_since).getTime();
  const fmt = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (!inv.state.reminder_sent) return `Reminder due ${fmt(w + t.reminder_after_min * 60_000)}`;
  const fromReminder = inv.reminded_at ? new Date(inv.reminded_at).getTime() + (t.no_response_after_min - t.reminder_after_min) * 60_000 : 0;
  return `No response at ${fmt(Math.max(w + t.no_response_after_min * 60_000, fromReminder))}`;
}

function Bubble({ m }: { m: Msg }) {
  const state = m.direction === "in" ? null : m.sent ? "sent" : m.error ? "failed" : "recorded";
  return (
    <div className={`bubble ${m.direction}`}>
      <div className="meta">
        {m.direction === "in" ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}
        <span>{m.direction === "in" ? `from ${m.from_addr}` : `to ${m.to_addr}`}</span>
        <span>· {new Date(m.created_at).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })}</span>
        <span className="pill grey">{m.kind}</span>
        {state && <span className={`pill ${state}`}>{state}</span>}
      </div>
      <div style={{ fontWeight: 500, marginBottom: 4 }}>{m.subject}</div>
      <pre>{m.body}</pre>
      {m.error && <div className="err">{m.error}</div>}
    </div>
  );
}

export default function CampaignPage() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = (await (await fetch(`/api/live/campaigns/${params.id}`)).json()) as Detail;
      if (res.ok) {
        setData(res);
        setError("");
      } else setError((res.errors ?? []).join(" ") || "Could not load the campaign.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const invs = data?.invitations ?? [];
  const count = (s: string) => invs.filter((i) => i.state.status === s).length;
  const campaignMsgs = (data?.messages ?? []).filter((m) => !m.invitation_id);

  return (
    <main className="shell">
      <TopBar
        back="/live"
        title="Campaign"
        right={
          <button type="button" className="round-btn" onClick={load} aria-label="Refresh">
            <RefreshCw size={16} className={loading ? "spin" : ""} />
          </button>
        }
      />

      {error && (
        <div className="alert red" style={{ marginBottom: 16 }}>
          <AlertTriangle size={16} /> {error}
        </div>
      )}

      {!data && !error && (
        <section className="card empty">
          <RefreshCw size={24} className="spin" />
          <div>Loading campaign…</div>
        </section>
      )}

      {data && (
        <>
          <section className="hero">
            <div>
              <h1 style={{ fontSize: "clamp(28px, 5vw, 40px)" }}>{data.campaign.name}</h1>
              <p>
                Started {new Date(data.campaign.created_at).toLocaleString()} ·{" "}
                {data.campaign.summary_sent_at ? `summary sent ${new Date(data.campaign.summary_sent_at).toLocaleString()}` : "summary pending"}
              </p>
            </div>
            <HeroStats
              items={[
                { num: count("AWAITING_REPLY"), label: "awaiting" },
                { num: count("CONFIRMED"), label: "confirmed" },
                { num: count("ESCALATED"), label: "escalated" },
              ]}
            />
          </section>

          <section className="card solid">
            <div className="card-head">
              <h2 className="card-title">Invitations</h2>
              <span className="muted small">
                Reminder after {data.timing.reminder_after_min} min · no response after {data.timing.no_response_after_min} min
              </span>
            </div>
            {invs.map((inv) => {
              const msgs = data.messages.filter((m) => m.invitation_id === inv.id);
              const isOpen = open === inv.id;
              const due = nextAction(inv, data.timing);
              const flags = [
                inv.state.counter_sent && "counter sent",
                inv.state.clarification_sent && "clarification sent",
                inv.state.reminder_sent && "reminder sent",
                inv.state.do_not_email && "do not email",
              ].filter(Boolean) as string[];
              return (
                <div className={`row-card ${isOpen ? "selected" : ""}`} key={inv.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : inv.id)}
                    style={{ all: "unset", cursor: "pointer", display: "block", width: "100%" }}
                    aria-expanded={isOpen}
                  >
                    <div className="row-head">
                      <span>
                        <span className="invite-id">{inv.invite_id}</span>{" "}
                        <span className="row-title" style={{ marginLeft: 6 }}>
                          {inv.ctx.creator_name || inv.ctx.creator_id}
                        </span>
                      </span>
                      <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                        <StatusPill status={inv.state.status} />
                        <ChevronDown size={16} style={{ transform: isOpen ? "rotate(180deg)" : "none", transition: "0.15s" }} />
                      </span>
                    </div>
                    <div className="row-meta">
                      {inv.creator_email} · {inv.state.status === "CONFIRMED" ? `agreed ${formatINR(inv.state.final_fee)}` : `offer ${formatINR(inv.state.current_offer)}`} ·
                      standard {formatINR(inv.ctx.standard_fee)} · max {formatINR(inv.ctx.max_fee)} · read by {inv.last_classifier}
                    </div>
                    {(flags.length > 0 || due) && (
                      <div className="row-foot" style={{ marginTop: 8 }}>
                        {flags.map((f) => (
                          <span key={f} className="pill grey">
                            {f}
                          </span>
                        ))}
                        {due && (
                          <span className="pill blue">
                            <Clock size={12} /> {due}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                  {isOpen && (
                    <div className="timeline">
                      {msgs.length === 0 && <div className="muted small">No messages yet.</div>}
                      {msgs.map((m) => (
                        <Bubble m={m} key={m.id} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          {campaignMsgs.length > 0 && (
            <section className="card">
              <div className="card-head">
                <h2 className="card-title">
                  <span className="icon-bubble">
                    <Mail />
                  </span>
                  Manager emails
                </h2>
              </div>
              <div className="timeline" style={{ marginTop: 0 }}>
                {campaignMsgs.map((m) => (
                  <Bubble m={m} key={m.id} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
