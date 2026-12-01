"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Database, Loader2, Plus, Radio, RefreshCw, ShieldAlert, Upload } from "lucide-react";
import type { PublicLiveStatus } from "@/lib/live/config";
import { HeroStats, TopBar } from "../components/ui";

interface CampaignItem {
  id: string;
  name: string;
  created_at: string;
  summary_sent_at: string | null;
  total: number;
  counts: Record<string, number>;
}

type Filter = "all" | "active" | "done";

export default function LivePage() {
  const [status, setStatus] = useState<PublicLiveStatus | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [showStart, setShowStart] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [starting, setStarting] = useState(false);
  const [startErrors, setStartErrors] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = (await (await fetch("/api/live/status")).json()) as PublicLiveStatus;
      setStatus(s);
      if (s.enabled) {
        const data = await (await fetch("/api/live/campaigns")).json();
        setCampaigns(data.campaigns ?? []);
        setLoadError(data.ok ? "" : (data.errors ?? []).join(" "));
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  async function start() {
    if (!file) return;
    setStarting(true);
    setStartErrors([]);
    try {
      const form = new FormData();
      form.append("file", file);
      if (name.trim()) form.append("name", name.trim());
      const res = await (await fetch("/api/live/campaigns", { method: "POST", body: form })).json();
      if (res.ok && res.campaign_id) {
        window.location.href = `/live/${res.campaign_id}`;
        return;
      }
      setStartErrors(res.errors?.length ? res.errors : ["Could not start the campaign."]);
    } catch (err) {
      setStartErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setStarting(false);
    }
  }

  const isActive = (c: CampaignItem) => (c.counts.AWAITING_REPLY ?? 0) > 0;
  const shown = useMemo(
    () => campaigns.filter((c) => (filter === "all" ? true : filter === "active" ? isActive(c) : !isActive(c))),
    [campaigns, filter],
  );
  const activeCount = campaigns.filter(isActive).length;
  const awaiting = campaigns.reduce((a, c) => a + (c.counts.AWAITING_REPLY ?? 0), 0);
  const confirmed = campaigns.reduce((a, c) => a + (c.counts.CONFIRMED ?? 0), 0);

  return (
    <main className="shell">
      <TopBar
        title="Live campaigns"
        right={
          <span className="chip hide-sm">
            <span className={`dot ${status?.enabled ? "on" : "off"}`} /> {status?.enabled ? "Live mode on" : "Live mode off"}
          </span>
        }
      />

      <section className="hero">
        <div>
          <h1>Live outreach</h1>
          <p>Real emails, real replies. Reminders and the final summary go out automatically on the cron schedule.</p>
        </div>
        <HeroStats
          items={[
            { num: status?.enabled ? activeCount : "—", label: "active campaigns" },
            { num: status?.enabled ? awaiting : "—", label: "awaiting reply" },
            { num: status?.enabled ? confirmed : "—", label: "confirmed" },
          ]}
        />
      </section>

      {status && !status.enabled && (
        <section className="card">
          <div className="alert amber">
            <Database size={18} />
            <div>
              <strong>Live mode is disabled.</strong> {status.reason}. Simulation mode still works. See Setup for the steps.
            </div>
          </div>
        </section>
      )}

      {status?.enabled && (
        <section className="card solid">
          <div className="card-head">
            <h2 className="card-title">Campaigns</h2>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="round-btn" onClick={load} aria-label="Refresh">
                <RefreshCw size={16} className={loading ? "spin" : ""} />
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setShowStart((v) => !v)}>
                <Plus size={17} /> New campaign
              </button>
            </div>
          </div>

          {showStart && (
            <div className="row-card" style={{ marginBottom: 16 }}>
              {!status.sending_real && (
                <div className="alert amber" style={{ marginBottom: 12 }}>
                  <AlertTriangle size={16} />
                  <div>
                    SEND_REAL_EMAILS is not <code>true</code> on the server, so emails will be <strong>recorded only</strong> and nothing
                    reaches creators.
                  </div>
                </div>
              )}
              {!status.inbound_address && (
                <div className="alert amber" style={{ marginBottom: 12 }}>
                  <AlertTriangle size={16} />
                  <div>INBOUND_ADDRESS is not set, so creator replies won&rsquo;t come back to the app. Check Setup.</div>
                </div>
              )}
              <div className="grid grid-2">
                <label className="drop" style={{ padding: 14 }}>
                  <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                  <span className="drop-icon">
                    <Upload size={18} />
                  </span>
                  <span>
                    <strong>{file ? file.name : "Choose roster (.xlsx)"}</strong>
                    <span className="muted small">Validated first. Nothing is sent if the file has errors.</span>
                  </span>
                </label>
                <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
                  <input className="input" placeholder="Campaign name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
                  <button type="button" className="btn btn-dark" disabled={!file || starting} onClick={start}>
                    {starting ? <Loader2 size={16} className="spin" /> : <Radio size={16} />} {starting ? "Starting…" : "Start live campaign"}
                  </button>
                </div>
              </div>
              {startErrors.length > 0 && (
                <div className="alert red" style={{ marginTop: 12 }}>
                  <ShieldAlert size={16} />
                  <div>
                    <strong>File rejected. Nothing was sent to creators.</strong>
                    <ul>
                      {startErrors.map((e, i) => (
                        <li key={i}>{e}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="tabs" style={{ marginBottom: 14 }} role="tablist">
            {(
              [
                ["all", "All", campaigns.length],
                ["active", "Active", activeCount],
                ["done", "Done", campaigns.length - activeCount],
              ] as const
            ).map(([key, label, n]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={`tab ${filter === key ? "active" : ""}`} onClick={() => setFilter(key)}>
                {label}
                <span className="count">{n}</span>
              </button>
            ))}
          </div>

          {loadError && (
            <div className="alert red" style={{ marginBottom: 12 }}>
              <AlertTriangle size={16} /> {loadError}
            </div>
          )}

          {shown.length === 0 && loaded && (
            <div className="empty">
              <Radio size={26} />
              <div>{campaigns.length === 0 ? "No live campaigns yet. Start one with “New campaign”." : "Nothing in this view."}</div>
            </div>
          )}

          {shown.map((c) => {
            const settled = c.total - (c.counts.AWAITING_REPLY ?? 0);
            const pct = c.total ? Math.round((settled / c.total) * 100) : 0;
            return (
              <Link className="row-card" href={`/live/${c.id}`} key={c.id}>
                <div className="row-head">
                  <span className="row-title">{c.name}</span>
                  {isActive(c) ? <span className="pill green">Active</span> : <span className="pill grey">{c.summary_sent_at ? "Summary sent" : "Done"}</span>}
                </div>
                <div className="row-meta">
                  {c.total} invitations · {settled} settled · started {new Date(c.created_at).toLocaleString()}
                </div>
                <div className="row-foot">
                  <div className="progress">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <span className="muted small">
                    Confirmed {c.counts.CONFIRMED ?? 0} · Declined {c.counts.DECLINED ?? 0} · Escalated {c.counts.ESCALATED ?? 0} · No response{" "}
                    {c.counts.NO_RESPONSE ?? 0}
                  </span>
                </div>
              </Link>
            );
          })}
        </section>
      )}
    </main>
  );
}
