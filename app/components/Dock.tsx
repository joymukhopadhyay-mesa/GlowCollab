"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Radio, Settings2 } from "lucide-react";

const ITEMS = [
  { href: "/", label: "Simulate", icon: LayoutDashboard, match: (p: string) => p === "/" },
  { href: "/live", label: "Live campaigns", icon: Radio, match: (p: string) => p.startsWith("/live") },
  { href: "/setup", label: "Setup", icon: Settings2, match: (p: string) => p.startsWith("/setup") },
];

export default function Dock() {
  const path = usePathname() ?? "/";
  return (
    <div className="dock-wrap">
      <nav className="dock" aria-label="Main">
        {ITEMS.map(({ href, label, icon: Icon, match }) => (
          <Link key={href} href={href} className={match(path) ? "active" : ""} aria-label={label} aria-current={match(path) ? "page" : undefined}>
            <Icon size={20} strokeWidth={1.8} />
            <span className="tip">{label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
