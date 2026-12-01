"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Inbox,
  Loader2,
  Mail,
  MessageSquareText,
  Play,
  Plus,
  ShieldAlert,
  Upload,
  XCircle,
} from "lucide-react";
import { listInvitations, parseWorkbook } from "@/lib/parse";
import type { RunResult } from "@/lib/types";
import { AiChip, CopyButton, HeroStats, StatCard, StatusPill, TopBar, formatINR, useGreeting } from "./components/ui";

interface ReplyEntry {
  text: string;
  noReply: boolean;
}

type InviteRow = { invite_id: string; creator_id: string };

export default function SimulatePage() {
  const greeting = useGreeting();
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [fileNote, setFileNote] = useState("");
  const [replies, setReplies] = useState<Record<string, ReplyEntry[]>>({});
  const [jsonOverride, setJsonOverride] = useState("");
  const [sendReal, setSendReal] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [requestError, setRequestError] = useState("");

  async function onFile(f: File | null) {
    setFile(f);
    setResult(null);
    setRequestError("");
    setReplies({});
    setInvites([]);
    setFileNote("");
    if (!f) return;
    try {
      const parsed = parseWorkbook(new Uint8Array(await f.arrayBuffer()));
      const list = listInvitations(parsed);
      setInvites(list);
      if (!parsed.ok) setFileNote("This file couldn't be read as .xlsx. Run it to see the full error list.");
      else if (list.length === 0) setFileNote("No invitations found. Run it to see the validation errors.");
    } catch {
      setFileNote("This file couldn't be read. Run it to see the full error list.");
    }
  }

  function update(inviteId: string, fn: (entries: ReplyEntry[]) => ReplyEntry[]) {
    setReplies((prev) => ({ ...prev, [inviteId]: fn(prev[inviteId] ?? []) }));
  }

  const repliesJson = useMemo(() => {
    const out: Record<string, (string | null)[]> = {};
    for (const [id, entries] of Object.entries(replies)) {
      if (entries.length === 0) continue;
      out[id] = entries.map((e) => (e.noReply || e.text.trim() === "" ? null : e.text));
    }
    return JSON.stringify(out);
  }, [replies]);

  async function run() {
    if (!file) return;
    setRunning(true);
    setResult(null);
    setRequestError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("replies", jsonOverride.trim() ? jsonOverride : repliesJson);
      if (sendReal) form.append("send_real", "true");
      const res = await fetch("/api/run", { method: "POST", body: form });
      setResult((await res.json()) as RunResult);
    } catch (err) {
      setRequestError(`The request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunning(false);
    }
  }

  const counts = useMemo(() => {
    const c = { CONFIRMED: 0, DECLINED: 0, NO_RESPONSE: 0, ESCALATED: 0 };
    for (const r of result?.results ?? []) c[r.status]++;
    return c;
  }, [result]);
  const total = result?.results.length ?? 0;
  const committed = (result?.results ?? []).reduce((a, r) => a + (r.fee ?? 0), 0);
  const pct = (n: number) => (total ? `${Math.round((n / total) * 100)}%` : undefined);

  return (
    <main className="shell">
      <TopBar right={<AiChip />} />

      <section className="hero">
        <div>
          <h1>{greeting}</h1>
          <p>Upload a roster, add how creators replied, and see every email and the final summary before anything is sent.</p>
        </div>
        <HeroStats
          items={[
            { num: invites.length || "—", label: "invitations" },
            { num: result?.ok ? counts.CONFIRMED : "—", label: "confirmed" },
            { num: result?.ok ? formatINR(committed) : "—", label: "fees committed" },
          ]}
        />
      </section>

      {/* 1. Roster */}
      <section className="card">
        <div className="card-head">
          <h2 className="card-title">
            <span className="icon-bubble">
              <FileSpreadsheet />
            </span>
            Roster
          </h2>
          {file && <span className="pill accent">{file.name}</span>}
        </div>
        <label
          className={`drop ${drag ? "drag" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            onFile(e.dataTransfer.files?.[0] ?? null);
          }}
        >
          <input
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => onFile(e.target.files?.[0] ?? null)}
          />
          <span className="drop-icon">
            <Upload size={20} />
          </span>
          <span>
            <strong>{file ? "Choose a different file" : "Drop your .xlsx here or browse"}</strong>
            <span className="muted small">Sheets &ldquo;Creators&rdquo; and &ldquo;Invitations&rdquo;, as in the template.</span>
          </span>
        </label>
        {fileNote && (
          <div className="alert amber" style={{ marginTop: 12 }}>
            <AlertTriangle size={16} /> {fileNote}
          </div>
        )}
      </section>

      {/* 2. Replies */}
      {invites.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2 className="card-title">
              <span className="icon-bubble">
                <MessageSquareText />
              </span>
              Creator replies
            </h2>
            <span className="muted small">{invites.length} invitations</span>
          </div>
          <p className="hint">
            Add each creator&rsquo;s replies in order. Tick &ldquo;No reply&rdquo; for a round with no answer. Leave an invitation empty for a
            creator who never answers.
          </p>
          {invites.map((inv) => {
            const entries = replies[inv.invite_id] ?? [];
            return (
              <div className="row-card" key={`${inv.invite_id}-${inv.creator_id}`}>
                <div className="row-head">
                  <span>
                    <span className="invite-id">{inv.invite_id}</span> <span className="muted small">· creator {inv.creator_id || "?"}</span>
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => update(inv.invite_id, (e) => [...e, { text: "", noReply: false }])}>
                    <Plus size={15} /> Add reply
                  </button>
                </div>
                {entries.length === 0 && <div className="row-meta">No replies: the creator gets one reminder, then counts as no response.</div>}
                {entries.map((entry, i) => (
                  <div className="reply-line" key={i}>
                    <div className="reply-num">{i + 1}.</div>
                    <div>
                      <textarea
                        className="input"
                        aria-label={`${inv.invite_id} reply ${i + 1}`}
                        placeholder="e.g. Sounds good, but could you do 12k?"
                        value={entry.text}
                        disabled={entry.noReply}
                        onChange={(ev) => update(inv.invite_id, (e) => e.map((x, j) => (j === i ? { ...x, text: ev.target.value } : x)))}
                      />
                      <div className="reply-tools">
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={entry.noReply}
                            onChange={(ev) => update(inv.invite_id, (e) => e.map((x, j) => (j === i ? { ...x, noReply: ev.target.checked } : x)))}
                          />
                          No reply
                        </label>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(inv.invite_id, (e) => e.filter((_, j) => j !== i))}>
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
          <details style={{ marginTop: 8 }}>
            <summary className="muted small" style={{ cursor: "pointer" }}>
              Advanced: paste replies as JSON instead
            </summary>
            <p className="hint" style={{ marginTop: 8 }}>
              Replaces the boxes above when filled in. Example: {`{"INV-001": ["yes", null]}`}
            </p>
            <textarea className="input json" value={jsonOverride} placeholder={repliesJson} onChange={(e) => setJsonOverride(e.target.value)} />
          </details>
        </section>
      )}

      {/* 3. Run */}
      <section className="card solid">
        <div className="card-head" style={{ marginBottom: 0 }}>
          <label className="toggle">
            <input type="checkbox" checked={sendReal} onChange={(e) => setSendReal(e.target.checked)} />
            <span className="track" />
            Send real emails
          </label>
          <button className="btn btn-primary" type="button" onClick={run} disabled={!file || running}>
            {running ? <Loader2 size={17} className="spin" /> : <Play size={17} />} {running ? "Running…" : "Run outreach"}
          </button>
        </div>
        <p className="hint" style={{ margin: "10px 0 0" }}>
          Off: every email is shown in the outbox only. On: emails are sent, but only if the server also allows real sending.
        </p>
      </section>

      {requestError && (
        <div className="alert red" role="alert">
          <XCircle size={16} /> {requestError}
        </div>
      )}

      {result && !result.ok && (
        <section className="card">
          <div className="alert red" role="alert">
            <ShieldAlert size={18} />
            <div>
              <strong>File rejected. Nothing was sent to creators.</strong>
              <ul>
                {result.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {result?.ok && (
        <>
          <div className="grid grid-4" style={{ marginBottom: 16 }}>
            <StatCard icon={<CheckCircle2 />} label="Confirmed" value={counts.CONFIRMED} total={total} tone="green" pill={pct(counts.CONFIRMED)} />
            <StatCard icon={<XCircle />} label="Declined" value={counts.DECLINED} total={total} tone="accent" pill={pct(counts.DECLINED)} />
            <StatCard icon={<Clock />} label="No response" value={counts.NO_RESPONSE} total={total} tone="amber" pill={pct(counts.NO_RESPONSE)} />
            <StatCard icon={<ShieldAlert />} label="Escalated" value={counts.ESCALATED} total={total} tone="red" pill={pct(counts.ESCALATED)} />
          </div>

          <div className="grid grid-2">
            <section className="card">
              <div className="card-head">
                <h2 className="card-title">Summary</h2>
                <CopyButton text={result.summary_text} />
              </div>
              <pre className="summary">{result.summary_text}</pre>
            </section>
            <section className="card">
              <div className="card-head">
                <h2 className="card-title">Invitations</h2>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Invite</th>
                      <th>Status</th>
                      <th>Fee</th>
                      <th>Read by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.results.map((r) => (
                      <tr key={r.invite_id}>
                        <td className="invite-id">{r.invite_id}</td>
                        <td>
                          <StatusPill status={r.status} />
                        </td>
                        <td>{r.fee === null ? "-" : formatINR(r.fee)}</td>
                        <td className="muted">{r.classifier}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}

      {result && result.emails.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2 className="card-title">
              <span className="icon-bubble">
                <Mail />
              </span>
              Outbox
            </h2>
            <span className="muted small">{result.emails.length} emails</span>
          </div>
          {result.emails.map((e, i) => {
            const state = e.sent ? "sent" : e.error ? "failed" : "recorded";
            return (
              <details className="mail" key={i}>
                <summary>
                  <span className="mail-subject">{e.subject}</span>
                  <span className="mail-meta">
                    to {e.to} <span className={`pill ${state}`}>{state}</span>
                  </span>
                  {e.error && <span className="err">{e.error}</span>}
                </summary>
                <pre>{e.body}</pre>
              </details>
            );
          })}
        </section>
      )}

      {!result && !file && (
        <section className="card empty">
          <Inbox size={28} />
          <div>Start by uploading the roster. You can use docs/test-files/valid.xlsx from the repo.</div>
        </section>
      )}
    </main>
  );
}
