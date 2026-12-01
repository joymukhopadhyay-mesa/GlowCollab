"use client";

import { useEffect, useState } from "react";
import { Check, Minus, Settings2 } from "lucide-react";
import type { PublicLiveStatus } from "@/lib/live/config";
import { CopyButton, TopBar } from "../components/ui";

function Item({ ok, title, detail }: { ok: boolean; title: string; detail: React.ReactNode }) {
  return (
    <div className="check-item">
      <span className={`state ${ok ? "ok" : "no"}`}>{ok ? <Check size={15} /> : <Minus size={15} />}</span>
      <div>
        <div style={{ fontWeight: 500 }}>{title}</div>
        <div className="muted small">{detail}</div>
      </div>
      <span className={`pill ${ok ? "green" : "grey"}`}>{ok ? "Ready" : "Not set"}</span>
    </div>
  );
}

export default function SetupPage() {
  const [s, setS] = useState<PublicLiveStatus | null>(null);
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    fetch("/api/live/status")
      .then((r) => r.json())
      .then(setS)
      .catch(() => setS(null));
  }, []);

  const webhookUrl = `${origin}/api/inbound`;
  const tickUrl = `${origin}/api/tick`;

  return (
    <main className="shell">
      <TopBar title="Setup" />
      <section className="hero">
        <div>
          <h1>Setup</h1>
          <p>What&rsquo;s configured on this server. Only on/off flags are shown here, never secret values.</p>
        </div>
      </section>

      <section className="card solid">
        <div className="card-head">
          <h2 className="card-title">
            <span className="icon-bubble">
              <Settings2 />
            </span>
            Simulation mode
          </h2>
        </div>
        <div className="checklist">
          <Item ok={Boolean(s?.ai_configured)} title="AI classifier (OPENROUTER_API_KEY)" detail="Gemini via OpenRouter reads replies. Without it, the keyword fallback is used." />
          <Item ok={Boolean(s?.resend_configured)} title="Resend (RESEND_API_KEY)" detail={`Sender: ${s?.email_from ?? "…"}`} />
          <Item ok={Boolean(s?.sending_real)} title="Real sending (SEND_REAL_EMAILS=true)" detail="Off means every email is recorded only. Keep it off for graders and tests." />
        </div>
      </section>

      <section className="card solid">
        <div className="card-head">
          <h2 className="card-title">Live mode</h2>
        </div>
        <div className="checklist">
          <Item ok={Boolean(s?.database)} title="Database (DATABASE_URL)" detail="Postgres (Neon/Supabase) for campaigns, state and message history." />
          <Item ok={Boolean(s?.inbound_address)} title="Receiving address (INBOUND_ADDRESS)" detail={s?.inbound_address ? `Creators reply to ${s.inbound_address}` : "A Resend receiving address. Set as Reply-To on creator emails."} />
          <Item ok={Boolean(s?.webhook_secret_set)} title="Webhook secret (RESEND_WEBHOOK_SECRET)" detail="Signing secret of the Resend webhook for email.received." />
          <Item ok={Boolean(s?.cron_secret_set)} title="Cron secret (CRON_SECRET)" detail={`Reminder after ${s?.reminder_after_min ?? 30} min, no response after ${s?.no_response_after_min ?? 60} min.`} />
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2 className="card-title">Endpoints to configure</h2>
        </div>
        <p className="hint">Resend → Webhooks → add endpoint, event <code>email.received</code>:</p>
        <div className="copyline" style={{ marginBottom: 16 }}>
          <code>{webhookUrl}</code>
          <CopyButton text={webhookUrl} />
        </div>
        <p className="hint">
          cron-job.org → every 5 minutes, POST, header <code>Authorization: Bearer &lt;CRON_SECRET&gt;</code>:
        </p>
        <div className="copyline">
          <code>{tickUrl}</code>
          <CopyButton text={tickUrl} />
        </div>
      </section>
    </main>
  );
}
