// Fee extraction from free text: "12k", "₹12,000", "12000/-", "Rs 12000", "1.2L", "1.5 lakh" -> number.

const MONEY_RE =
  /(₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|l)?\b(\s*\/-)?/gi;

// Numbers followed by these words are audience/size stats, not fees.
const NON_FEE_AFTER =
  /^\s*(\+\s*)?(followers?|subs(cribers?)?|views?|likes?|reach|audience|people|members|impressions|fans|reels?|stories|story|posts?|videos?|days?|weeks?|hours?|hrs?|mins?|minutes?|months?|years?|%|percent|x\b|times)/i;

function stripDates(text: string): string {
  return text
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, " ")
    .replace(/\b\d{1,2}(st|nd|rd|th)\b/gi, " ");
}

/** All fee-like amounts in the text, in order. */
export function extractFees(text: string): number[] {
  if (!text) return [];
  const clean = stripDates(text);
  const out: number[] = [];
  for (const m of clean.matchAll(MONEY_RE)) {
    const [whole, currency, digits, suffixRaw, slash] = m;
    const after = clean.slice((m.index ?? 0) + whole.length);
    if (NON_FEE_AFTER.test(after)) continue;
    let n = Number(digits.replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const suffix = (suffixRaw ?? "").toLowerCase();
    if (suffix === "k" || suffix === "thousand") n *= 1_000;
    else if (suffix.startsWith("l")) n *= 100_000;
    n = Math.round(n);
    const marked = Boolean(currency || suffix || slash);
    // Bare small numbers ("2 reels", "3") are not fees; bare amounts >= 500 are.
    if (!marked && n < 500) continue;
    if (n <= 0) continue;
    out.push(n);
  }
  return out;
}

/** The fee the creator names. When several amounts appear, the LAST one is taken (usually the ask). */
export function parseFee(text: string | null | undefined): number | null {
  const all = extractFees(text ?? "");
  return all.length ? all[all.length - 1] : null;
}

/** Normalise a fee value coming from the AI (number or string) to a positive integer or null. */
export function normaliseFee(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  if (typeof v === "string") return parseFee(v);
  return null;
}
