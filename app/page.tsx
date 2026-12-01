"use client";

import { useMemo, useState } from "react";
import { listInvitations, parseWorkbook } from "@/lib/parse";
import type { RunResult } from "@/lib/types";

interface ReplyEntry {
  text: string;
  noReply: boolean;
}

type InviteRow = { invite_id: string; creator_id: string };

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [fileNote, setFileNote] = useState<string>("");
  const [replies, setReplies] = useState<Record<string, ReplyEntry[]>>({});
  const [jsonOverride, setJsonOverride] = useState("");
  const [sendReal, setSendReal] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [requestError, setRequestError] = useState("");
  const [copied, setCopied] = useState(false);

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
      if (!parsed.ok) setFileNote("This file could not be read as .xlsx. Run it to see the full error list.");
      else if (list.length === 0) setFileNote("No invitations found. Run it to see the validation errors.");
    } catch {
      setFileNote("This file could not be read. Run it to see the full error list.");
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
    setCopied(false);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("replies", jsonOverride.trim() ? jsonOverride : repliesJson);
      if (sendReal) form.append("send_real", "true");
      const res = await fetch("/api/run", { method: "POST", body: form });
      const data = (await res.json()) as RunResult;
      setResult(data);
    } catch (err) {
      setRequestError(`The request failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunning(false);
    }
  }

  async function copySummary() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.summary_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <main>
      <h1>Glowleaf creator outreach</h1>
      <p className="lead">Upload the creator roster, add any creator replies, and run the outreach.</p>

      <section className="card">
        <h2>1. Roster file</h2>
        <p className="hint">An .xlsx file with a &ldquo;Creators&rdquo; sheet and an &ldquo;Invitations&rdquo; sheet.</p>
        <input
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
        {fileNote && <p className="notice" style={{ marginTop: 12 }}>{fileNote}</p>}
      </section>

      {invites.length > 0 && (
        <section className="card">
          <h2>2. Creator replies (simulation)</h2>
          <p className="hint">
            Add each creator&rsquo;s replies in order. Tick &ldquo;No reply&rdquo; for a round with no answer. An invitation
            with no replies counts as a creator who never answers.
          </p>
          {invites.map((inv) => {
            const entries = replies[inv.invite_id] ?? [];
            return (
              <div className="invite" key={`${inv.invite_id}-${inv.creator_id}`}>
                <div className="invite-head">
                  <span>
                    <span className="invite-id">{inv.invite_id}</span>{" "}
                    <span className="hint">creator {inv.creator_id || "?"}</span>
                  </span>
                  <button type="button" onClick={() => update(inv.invite_id, (e) => [...e, { text: "", noReply: false }])}>
                    + Add reply
                  </button>
                </div>
                {entries.map((entry, i) => (
                  <div className="reply-row" key={i}>
                    <div className="reply-num">{i + 1}.</div>
                    <div>
                      <textarea
                        aria-label={`${inv.invite_id} reply ${i + 1}`}
                        placeholder="Creator's reply, e.g. Sounds good, but could you do 12k?"
                        value={entry.text}
                        disabled={entry.noReply}
                        onChange={(ev) =>
                          update(inv.invite_id, (e) => e.map((x, j) => (j === i ? { ...x, text: ev.target.value } : x)))
                        }
                      />
                      <div className="reply-controls">
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={entry.noReply}
                            onChange={(ev) =>
                              update(inv.invite_id, (e) =>
                                e.map((x, j) => (j === i ? { ...x, noReply: ev.target.checked } : x)),
                              )
                            }
                          />
                          No reply
                        </label>
                        <button
                          type="button"
                          className="link"
                          onClick={() => update(inv.invite_id, (e) => e.filter((_, j) => j !== i))}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
          <details style={{ marginTop: 12 }}>
            <summary className="hint" style={{ cursor: "pointer" }}>Advanced: paste replies as JSON instead</summary>
            <p className="hint">If filled in, this replaces the boxes above. Example: {`{"INV-001": ["yes", null]}`}</p>
            <textarea
              className="json"
              value={jsonOverride}
              placeholder={repliesJson}
              onChange={(e) => setJsonOverride(e.target.value)}
            />
          </details>
        </section>
      )}

      <section className="card">
        <h2>{invites.length > 0 ? "3." : "2."} Run</h2>
        <div className="run-row">
          <button className="primary" type="button" onClick={run} disabled={!file || running}>
            {running ? "Running…" : "Run outreach"}
          </button>
          <label className="check">
            <input type="checkbox" checked={sendReal} onChange={(e) => setSendReal(e.target.checked)} />
            Send real emails
          </label>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          Without this box ticked, emails are only shown in the outbox below. Real sending also has to be switched on in the
          server settings.
        </p>
      </section>

      {requestError && (
        <section className="errors" role="alert">
          {requestError}
        </section>
      )}

      {result && !result.ok && (
        <section className="card">
          <div className="errors" role="alert">
            <strong>The file was rejected. No emails went to creators.</strong>
            <ul>
              {result.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {result && result.ok && (
        <>
          <section className="card">
            <div className="summary-head">
              <h2 style={{ margin: 0 }}>Summary</h2>
              <button type="button" onClick={copySummary}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <pre className="summary">{result.summary_text}</pre>
          </section>

          <section className="card">
            <h2>Invitations</h2>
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
                        <span className={`badge ${r.status}`}>{r.status}</span>
                      </td>
                      <td>{r.fee ?? "-"}</td>
                      <td>{r.classifier}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {result && result.emails.length > 0 && (
        <section className="card">
          <h2>Outbox ({result.emails.length})</h2>
          {result.emails.map((e, i) => {
            const state = e.sent ? "sent" : e.error ? "failed" : "recorded";
            return (
              <details className="email" key={i}>
                <summary>
                  <div className="email-subject">{e.subject}</div>
                  <div className="email-meta">
                    to {e.to} · <span className={`badge ${state}`}>{state}</span>
                  </div>
                  {e.error && <div className="email-error">{e.error}</div>}
                </summary>
                <pre>{e.body}</pre>
              </details>
            );
          })}
        </section>
      )}
    </main>
  );
}
