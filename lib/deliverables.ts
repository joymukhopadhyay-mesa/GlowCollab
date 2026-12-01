// Deterministic check: does a reply ask to change the deliverables (e.g. "1 reel and 1 story" when the
// invitation says "1 Reel and 2 Stories")? Used by the fallback classifier and as a safety net on top
// of the AI. Restating the same deliverables is NOT a change.
import { normaliseText } from "./prefilter";

type Unit = "reel" | "story" | "post" | "video" | "short" | "carousel" | "tiktok" | "live";

const UNIT_WORD = "(reels?|stor(?:y|ies)|posts?|videos?|shorts?|carousels?|tiktoks?|lives?)";
const NUMBER_WORD = "(\\d+|a|an|one|single|two|three|four|five|six|seven|eight|nine|ten)";
const COUNT_RE = new RegExp(
  `\\b${NUMBER_WORD}\\s+(?:(?:more|extra|additional|instagram|insta|ig|youtube|yt|tiktok|static|feed)\\s+){0,2}${UNIT_WORD}\\b`,
  "g",
);
const WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
// "skip the stories", "no reels", "a post instead of the reel", "swap a story for a post"
const CHANGE_CUE_RE = new RegExp(
  `\\b(no|skip|drop|without|fewer|less|reduce|remove|exclude|instead of|rather than|swap|replace|change)\\b[^.?!\\n]{0,25}\\b${UNIT_WORD}\\b` +
    `|\\b${UNIT_WORD}\\b[^.?!\\n]{0,25}\\b(instead|rather than)\\b`,
);
const ONLY_RE = /\b(only|just)\b/;

// Words that signal a change when a reply is talking about deliverables. Deliberately leaves out words that are
// common in plain fee talk ("more", "just", "no", "also", "plus", "add").
const HINT_RE =
  /\b(only|instead|rather|swap|replace|change|different|extra|additional|fewer|less|skip|drop|without|remove|exclude|another|alternative|but not)\b/;
const UNITISH_RE = /\b(reels?|stor(?:y|ies)|posts?|videos?|shorts?|carousels?|tiktoks?|lives?|content|youtube|instagram|deliverables?)\b/;

/**
 * Corroboration for the AI's own "deliverables_change" label. Stating a price for one item
 * ("I charge 20k for a Reel") has no change hint, so the AI's label is dropped in that case.
 */
export function hasChangeHint(text: string | null | undefined): boolean {
  const t = normaliseText(text ?? "");
  return HINT_RE.test(t) && UNITISH_RE.test(t);
}

function unitOf(word: string): Unit {
  const w = word.toLowerCase();
  if (w.startsWith("reel")) return "reel";
  if (w.startsWith("stor")) return "story";
  if (w.startsWith("post")) return "post";
  if (w.startsWith("video")) return "video";
  if (w.startsWith("short")) return "short";
  if (w.startsWith("carousel")) return "carousel";
  if (w.startsWith("tiktok")) return "tiktok";
  return "live";
}

/** "1 Reel and 2 Stories" -> { reel: 1, story: 2 } */
export function countUnits(text: string | null | undefined): Map<Unit, number> {
  const out = new Map<Unit, number>();
  for (const m of normaliseText(text ?? "").matchAll(COUNT_RE)) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : (WORDS[m[1]] ?? 0);
    if (n <= 0 || n > 100) continue;
    const u = unitOf(m[2]);
    out.set(u, (out.get(u) ?? 0) + n);
  }
  return out;
}

/** True when the reply asks for different deliverables than the invitation offers. */
export function asksToChangeDeliverables(reply: string | null | undefined, deliverables: string | null | undefined): boolean {
  const t = normaliseText(reply ?? "");
  if (!t.trim()) return false;
  if (CHANGE_CUE_RE.test(t)) return true;
  const offered = countUnits(deliverables);
  if (offered.size === 0) return false; // nothing to compare against; leave it to the AI
  const asked = countUnits(t);
  if (asked.size === 0) return false;
  for (const [unit, n] of asked) if ((offered.get(unit) ?? 0) !== n) return true;
  // "can we do just 1 reel" when stories were also offered
  if (ONLY_RE.test(t)) for (const unit of offered.keys()) if (!asked.has(unit)) return true;
  return false;
}
