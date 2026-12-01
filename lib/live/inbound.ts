// Helpers for inbound creator emails: invite ID from subject, sender address, quote/signature stripping.

/** "[INV-001]" anywhere in the subject (also inside "Re: Fwd: ..."). Returns the ID as written, or null. */
export function extractInviteId(subject: string | null | undefined): string | null {
  const m = (subject ?? "").match(/\[\s*(INV-[^\]\s]+)\s*\]/i);
  return m ? m[1] : null;
}

/** "Riya Kapoor <Riya@Example.com>" -> "riya@example.com". */
export function extractAddress(from: string | null | undefined): string {
  const s = (from ?? "").trim();
  const angle = s.match(/<([^<>\s]+@[^<>\s]+)>/);
  const bare = s.match(/[^\s<>"',;:]+@[^\s<>"',;:]+/);
  return (angle?.[1] ?? bare?.[0] ?? s).trim().toLowerCase();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** Very small HTML -> text conversion, dropping quoted blocks (used when an email has no text part). */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<div[^>]*class="[^"]*gmail_quote[^"]*"[\s\S]*$/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Earliest of these markers ends the creator's new text.
const CUT_MARKERS: RegExp[] = [
  /^[ \t]*On\b[^\n]{0,300}(\n[^\n]{0,200})?\bwrote:[ \t]*$/im, // Gmail/Apple: "On Mon, 1 Dec 2026 ... wrote:" (may wrap)
  /^[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}/im,
  /^[ \t]*-{2,}[ \t]*Forwarded message[ \t]*-{2,}/im,
  /^[ \t]*From:[^\n]*\n[ \t]*(Sent|Date):/im, // Outlook header block
  /^[ \t]*_{8,}[ \t]*$/m, // Outlook separator line
  /^--[ \t]*$/m, // standard signature delimiter
  /^[ \t]*Sent from my [^\n]*$/im,
  /^[ \t]*Get Outlook for [^\n]*$/im,
];

/** Keep only the new part of a reply: drop quoted earlier messages and signatures. */
export function stripQuoted(text: string | null | undefined): string {
  let s = (text ?? "").replace(/\r\n?/g, "\n");
  let cut = s.length;
  for (const re of CUT_MARKERS) {
    const m = re.exec(s);
    if (m && m.index < cut) cut = m.index;
  }
  s = s.slice(0, cut);
  return s
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
