// Code pre-filter that runs BEFORE any AI call: detects requests to stop emailing, and abusive replies.
// An abusive reply is treated exactly like an opt-out: DECLINED, do_not_email, nothing more is ever sent.

// "fuck", "f*ck", "f***", "fck", "fuk", "fk" ...
const F_WORD = "(?:f+u+c+k+|f+[*#@%]+(?:c?k+)?|f+c+k+|f+u+k+|f+k+|feck)";

/**
 * Abuse aimed AT the sender ("fuck off", "go to hell", "you are scammers").
 * Deliberately narrow: profanity used for emphasis ("fuck yeah, 12k works!") is NOT abuse.
 */
const ABUSE_PATTERNS: RegExp[] = [
  // (?![\w']) so "fuck you're amazing" (praise) is not matched, but "fuck you" / "fuck you." is
  new RegExp(`\\b${F_WORD}\\s*(?:off|yourselves?|your|ur|you|u|ya)(?![\\w'])`),
  /\b(?:piss|bugger|sod|bog|naff)\s+off\b/,
  /\bget\s+(?:lost(?!\s+in\b)|stuffed|knotted)\b/,
  /\bgo\s+(?:to\s+hell|jump|drown|die)\b/,
  /\b(?:screw|damn|curse)\s+(?:you|u)(?![\w'])/,
  /\bup\s+yours\b/,
  /(?<!\b(?:can'?t|cannot|won'?t|couldn'?t|wouldn'?t|didn'?t)\s)\bshut\s+(?:up|the\s+\w+\s+up)\b/,
  /\bdie\s+in\s+a\s+(?:fire|hole)\b/,
  /\b(?:you|ya)(?:'re|\s+are|\s+r|\s+all\s+are|\s+guys\s+are|\s+people\s+are|\s+lot\s+are)\s+(?:(?:an?|such|so|totally|absolutely|complete|utter|total|bloody|stupid|f\w+ing)\s+){0,3}(?:idiots?|morons?|scum|scammers?|scam|bastards?|assholes?|arseholes?|jerks?|pathetic|useless|stupid|dumb|trash|garbage|spammers?|losers?|crooks?|frauds?|cheats?|liars?|clowns?|disgusting)\b/,
];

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

/** A reply that insults or tells the sender to go away. */
export function isAbusive(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = normaliseText(text);
  return ABUSE_PATTERNS.some((re) => re.test(t));
}

/** True if the creator asks not to be emailed again, or the reply is abusive (treated the same). */
export function isOptOut(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = normaliseText(text);
  return OPT_OUT_PATTERNS.some((re) => re.test(t)) || ABUSE_PATTERNS.some((re) => re.test(t));
}
