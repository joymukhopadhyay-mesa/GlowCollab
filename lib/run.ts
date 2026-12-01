// runCampaign: parse -> validate (all-or-nothing) -> simulate each invitation -> summaries -> deliver.
import type { ClassifiedReply, ClassifierName, InviteResult, Invitation, OutgoingEmail, RunResult, FinalStatus, ReplyContext } from "./types";
import { parseWorkbook } from "./parse";
import { validateWorkbook } from "./validate";
import { classifyReply, classifyOptionsFromEnv } from "./classify";
import { classifyFallback } from "./fallback";
import { isOptOut } from "./prefilter";
import { isFinal, startInvite, step } from "./rules";
import { rejectionEmail, summaryEmail, summaryText, type InviteContext } from "./emails";
import { deliver, type ResendLike } from "./mailer";

export type Replies = Record<string, (string | null)[]>;

export interface RunOptions {
  /** The request explicitly asked for real sending (still needs SEND_REAL_EMAILS=true). */
  sendReal?: boolean;
  env?: Record<string, string | undefined>;
  /** Override the classifier (tests). Defaults to Gemini-with-fallback from env. */
  classify?: (text: string, context?: ReplyContext) => Promise<ClassifiedReply>;
  resend?: ResendLike;
  /** Invitations simulated in parallel. */
  concurrency?: number;
  /** After this many ms of AI time, remaining replies use the fallback classifier. */
  budgetMs?: number;
  sendDelayMs?: number;
}

const EXAMPLE = `{"INV-001": ["reply 1", "reply 2"], "INV-003": [null, null]}`;

/** Validate the replies input. Accepts an object or a JSON string. */
export function parseReplies(input: unknown): { ok: true; replies: Replies } | { ok: false; errors: string[] } {
  let value = input;
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return { ok: true, replies: {} };
  }
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { ok: false, errors: [`replies: not valid JSON. Expected an object like ${EXAMPLE}`] };
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, errors: [`replies: must be a JSON object like ${EXAMPLE}`] };
  }
  const replies: Replies = {};
  const errors: string[] = [];
  for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (v === null) {
      replies[key] = [null];
    } else if (typeof v === "string") {
      replies[key] = [v];
    } else if (Array.isArray(v) && v.every((x) => x === null || typeof x === "string")) {
      replies[key] = v as (string | null)[];
    } else {
      errors.push(`replies: "${key}" must be a list of replies, each a string or null`);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, replies };
}

function contextFor(inv: Invitation, creator: { name: string; email: string; standard_fee: number; max_fee: number }): InviteContext {
  return {
    invite_id: inv.invite_id,
    campaign: inv.campaign,
    product: inv.campaign,
    deliverables: inv.deliverables,
    post_deadline: inv.post_deadline,
    manager_email: inv.manager_email,
    creator_id: inv.creator_id,
    creator_name: creator.name,
    creator_email: creator.email,
    standard_fee: creator.standard_fee,
    max_fee: creator.max_fee,
  };
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

interface SimOutcome {
  result: InviteResult;
  emails: OutgoingEmail[];
}

async function simulateInvite(
  ctx: InviteContext,
  queue: (string | null)[],
  classify: (text: string, context: ReplyContext) => Promise<ClassifiedReply>,
): Promise<SimOutcome> {
  let { state, emails } = startInvite(ctx);
  const all: OutgoingEmail[] = [...emails];
  let lastClassifier: ClassifierName | "none" = "none";
  let i = 0;
  // Each loop consumes one reply slot; after the list ends, silence counts as "no reply".
  // Termination: once the list is exhausted, at most 2 no-reply steps reach a final status.
  const maxSteps = queue.length + 5;
  for (let n = 0; n < maxSteps && !isFinal(state.status); n++) {
    const reply = i < queue.length ? queue[i] : null;
    i++;
    if (reply === null || reply.trim() === "") {
      ({ state, emails } = step(state, { type: "no_reply" }, ctx));
    } else {
      const c = await classify(reply, { deliverables: ctx.deliverables });
      lastClassifier = c.classifier;
      ({ state, emails } = step(state, { type: "reply", text: reply, classification: c }, ctx));
    }
    all.push(...emails);
  }
  if (!isFinal(state.status)) state = { ...state, status: "NO_RESPONSE" }; // safety net
  const status = state.status as FinalStatus;
  return {
    result: {
      invite_id: ctx.invite_id,
      status,
      fee: status === "CONFIRMED" && state.final_fee !== null ? Math.round(state.final_fee) : null,
      classifier: lastClassifier,
    },
    emails: all,
  };
}

function fail(errors: string[], emails: RunResult["emails"] = []): RunResult {
  return { ok: false, errors, summary_text: "", results: [], emails };
}

export async function runCampaign(
  file: Uint8Array | ArrayBuffer | null | undefined,
  repliesInput: unknown,
  options: RunOptions = {},
): Promise<RunResult> {
  try {
    const env = options.env ?? process.env;
    const repliesParsed = parseReplies(repliesInput);
    const parsed = parseWorkbook(file);
    const validation = validateWorkbook(parsed);

    if (!validation.ok) {
      // All-or-nothing: ZERO creator emails. Tell every valid manager what is wrong.
      const errors = [...validation.errors, ...(repliesParsed.ok ? [] : repliesParsed.errors)];
      const notices = validation.managerEmails.map((m) => rejectionEmail(m, validation.errors));
      const delivered = await deliver(notices, { sendReal: options.sendReal, env, resend: options.resend, delayMs: options.sendDelayMs });
      return fail(errors, delivered);
    }
    if (!repliesParsed.ok) return fail(repliesParsed.errors);

    const { creators, invitations } = validation.data;
    const replies = repliesParsed.replies;

    // Classifier with per-run cache and an overall AI time budget.
    const started = Date.now();
    const budgetMs = options.budgetMs ?? 25000;
    const baseClassify =
      options.classify ?? ((t: string, c?: ReplyContext) => classifyReply(t, classifyOptionsFromEnv(env), c));
    const cache = new Map<string, Promise<ClassifiedReply>>();
    const classify = (text: string, context: ReplyContext): Promise<ClassifiedReply> => {
      const key = `${context.deliverables ?? ""}\u0000${text.trim()}`;
      const hit = cache.get(key);
      if (hit) return hit;
      let p: Promise<ClassifiedReply>;
      if (isOptOut(text)) {
        p = Promise.resolve({ intent: "OPT_OUT", fee: null, out_of_scope: [], deal_intent: "DECLINE", classifier: "prefilter" });
      } else if (Date.now() - started >= budgetMs) {
        p = Promise.resolve({ ...classifyFallback(text, context), classifier: "fallback", fallback_reason: "AI time budget used up" });
      } else {
        p = baseClassify(text, context).catch((err) => ({
          ...classifyFallback(text, context),
          classifier: "fallback" as const,
          fallback_reason: err instanceof Error ? err.message : String(err),
        }));
      }
      cache.set(key, p);
      return p;
    };

    const outcomes = await pool(invitations, options.concurrency ?? 4, (inv) => {
      const creator = creators.get(inv.creator_id)!;
      return simulateInvite(contextFor(inv, creator), replies[inv.invite_id] ?? [], classify);
    });

    const results = outcomes.map((o) => o.result);
    const outgoing: OutgoingEmail[] = outcomes.flatMap((o) => o.emails);

    // One summary per manager, covering only their invitations, in sheet order.
    const byManager = new Map<string, { to: string; results: InviteResult[] }>();
    invitations.forEach((inv, idx) => {
      const key = inv.manager_email.toLowerCase();
      if (!byManager.has(key)) byManager.set(key, { to: inv.manager_email, results: [] });
      byManager.get(key)!.results.push(results[idx]);
    });
    for (const { to, results: rs } of byManager.values()) outgoing.push(summaryEmail(to, rs));

    const emails = await deliver(outgoing, {
      sendReal: options.sendReal,
      env,
      resend: options.resend,
      delayMs: options.sendDelayMs,
    });

    return { ok: true, errors: [], summary_text: summaryText(results), results, emails };
  } catch (err) {
    return fail([`Unexpected error while running the campaign: ${err instanceof Error ? err.message : String(err)}`]);
  }
}
