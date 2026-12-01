"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, Copy, Sparkles } from "lucide-react";

export function TopBar({ back, title, right }: { back?: string; title?: string; right?: React.ReactNode }) {
  return (
    <header className="topbar" style={{ position: "relative" }}>
      {back ? (
        <Link href={back} className="round-btn" aria-label="Back">
          <ArrowLeft size={18} />
        </Link>
      ) : (
        <Link href="/" className="brand">
          <span className="brand-dot" aria-hidden />
          Glowleaf
        </Link>
      )}
      {title && <div className="topbar-title">{title}</div>}
      <div className="topbar-right">
        {right}
        <div className="avatar" aria-hidden>
          G
        </div>
      </div>
    </header>
  );
}

export function AiChip() {
  return (
    <span className="chip hide-sm">
      <Sparkles size={16} /> Gemini assist
    </span>
  );
}

export function useGreeting(): string {
  const [g, setG] = useState("Hello");
  useEffect(() => {
    const h = new Date().getHours();
    setG(h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening");
  }, []);
  return g;
}

export function HeroStats({ items }: { items: { num: React.ReactNode; label: string }[] }) {
  return (
    <div className="hero-stats">
      {items.map((s) => (
        <div className="hero-stat" key={s.label}>
          <div className="num">{s.num}</div>
          <div className="lbl">{s.label}</div>
        </div>
      ))}
    </div>
  );
}

export const STATUS_LABEL: Record<string, string> = {
  CONFIRMED: "Confirmed",
  DECLINED: "Declined",
  NO_RESPONSE: "No response",
  ESCALATED: "Escalated",
  AWAITING_REPLY: "Awaiting reply",
};

export function StatusPill({ status }: { status: string }) {
  return <span className={`pill ${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? <Check size={15} /> : <Copy size={15} />} {done ? "Copied" : label}
    </button>
  );
}

/** Stat card in the reference style: icon bubble, big number, a bar per invitation. */
export function StatCard({
  icon,
  label,
  value,
  total,
  tone,
  pill,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  total: number;
  tone: "green" | "red" | "amber" | "accent";
  pill?: string;
}) {
  const bars = Math.max(total, 1);
  return (
    <div className="card stat-card">
      <div className="stat-top">
        <span className="icon-bubble">{icon}</span>
        {label}
      </div>
      <div className="stat-value">
        <span className="num">{value}</span>
        {pill && <span className={`pill ${tone === "accent" ? "accent" : tone}`}>{pill}</span>}
      </div>
      <div className="bars" aria-hidden>
        {Array.from({ length: Math.min(bars, 24) }, (_, i) => (
          <span key={i} className={i < value ? `hit ${tone === "accent" ? "" : tone}` : ""} />
        ))}
      </div>
    </div>
  );
}

export function formatINR(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  const s = String(Math.round(n));
  if (s.length <= 3) return `₹${s}`;
  return `₹${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${s.slice(-3)}`;
}
