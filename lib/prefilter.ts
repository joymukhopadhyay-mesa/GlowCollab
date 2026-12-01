// Code pre-filter that runs BEFORE any AI call: detects requests to stop emailing.

const OPT_OUT_PATTERNS: RegExp[] = [
  /\b(don'?t|do not|dont|never|pls don'?t|please don'?t)\s+(ever\s+)?(e-?mail|contact|message|write to|reach out to|mail|spam)\s+(me|us)\b/,
  /\bunsubscribe\b/,
  /\bstop\s+(contacting|e-?mailing|messaging|sending|writing|spamming|reaching out|mailing)\b/,
  /\bstop\s+(e-?mail|messag)\w*\s+me\b/,
  /\bremove\s+me\b/,
  /\b(take|delete|drop)\s+me\s+off\b/,
  /\bopt(ing)?[\s-]?out\b/,
  /\bno\s+(more|further)\s+(e-?mails?|messages|contact|outreach)\b/,
  /\bleave\s+me\s+alone\b/,
  /\bnot\s+contact\s+me\b/,
];

export function normaliseText(text: string): string {
  return text
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase();
}

export function isOptOut(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = normaliseText(text);
  return OPT_OUT_PATTERNS.some((re) => re.test(t));
}
