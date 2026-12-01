# Glowleaf creator outreach

A small web app for Glowleaf Skincare's brand manager. Upload the creator roster (Excel), and the app
emails every invited creator, reads their replies, negotiates fees within the approved limits, escalates
anything outside the brief to the manager, and sends one summary when every invitation is settled.

- **Stack:** Next.js (App Router) + TypeScript, SheetJS, Gemini via OpenRouter (Google providers only), Resend, zod, Vitest.
- **No login.** One page plus a JSON API.
- **Simulation mode (Phase 1):** creator replies are supplied with the request, and emails go to an outbox
  (nothing is sent unless you explicitly ask for it).

## How it works

```
Excel ──► lib/parse.ts ──► lib/validate.ts ──(any error)──► rejection email to manager, zero creator emails
                                 │
                                 ▼ (valid)
            for each invitation: lib/rules.ts (state machine, no AI)
                 ▲                     │
   reply text ──►│ lib/classify.ts     ▼
                 │ (Gemini reads,  lib/emails.ts (fixed templates, no AI)
                 │  fallback.ts if         │
                 │  AI fails)              ▼
                                   lib/mailer.ts (outbox, or Resend when explicitly asked)
                                           │
                                           ▼
                              "Creator outreach summary" per manager
```

All business logic lives in `/lib` as plain functions. `app/api/run/route.ts` is a thin adapter around
`runCampaign(file, replies, options)` in `lib/run.ts`.

| File | Job |
| --- | --- |
| `lib/parse.ts` | Excel bytes → rows (never throws, also runs in the browser) |
| `lib/validate.ts` | Whole-file validation; returns every error as a sentence |
| `lib/prefilter.ts` | Opt-out phrase detection, runs before any AI call |
| `lib/classify.ts` | The **only** file that talks to the AI; returns `{intent, fee, out_of_scope}` |
| `lib/fallback.ts` | Keyword/regex classifier used whenever the AI is unavailable |
| `lib/fees.ts` | "12k", "₹12,000", "12000/-", "1.5 lakh" → number |
| `lib/rules.ts` | Deterministic negotiation state machine |
| `lib/emails.ts` | Every email (subject + body) from fixed templates |
| `lib/mailer.ts` | Records to the outbox, or sends with Resend |
| `lib/run.ts` | `runCampaign()` orchestrates all of the above |

## Setup (local)

Requires Node 20+.

```bash
npm install
cp .env.example .env.local   # then fill in the values (never commit .env.local)
npm run check-keys           # one tiny AI call + one read-only Resend call; prints PASS/FAIL
npm run dev                  # http://localhost:3000
npm test                     # Vitest (no real AI or email calls)
```

### Environment variables

Only the names are listed here. Put the values in `.env.local` locally and in the Vercel project
settings for deployment.

| Name | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter key used to reach Google's Gemini models. Without it, every reply uses the fallback classifier. |
| `GEMINI_MODEL` | OpenRouter model ID; must start with `google/`. Default: `google/gemini-3.5-flash-lite`. |
| `RESEND_API_KEY` | Resend key, used only for real sending. |
| `EMAIL_FROM` | Sender address, e.g. `onboarding@resend.dev`, or an address on your verified Resend domain. |
| `SEND_REAL_EMAILS` | Must be `true` for real sending to be possible at all. Anything else means outbox only. |

> **Resend test sender:** without a verified domain, Resend's test sender `onboarding@resend.dev` only
> delivers to the email address of the Resend account owner. Other recipients get an error, which the
> app records on that email in the outbox while it carries on with the rest. To email real creators,
> verify a domain in Resend and set `EMAIL_FROM` to an address on it.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js |
| `npm test` | Run the Vitest suite |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check-keys` | Phase 0 key check (sends no email) |
| `npm run make-test-files` | Regenerate `docs/test-files/` |

## API

### `POST /api/run`

`multipart/form-data` fields:

| Field | Required | Value |
| --- | --- | --- |
| `file` | yes | The `.xlsx` roster (sheets `Creators` and `Invitations`) |
| `replies` | no | JSON string: `{"INV-001": ["reply 1", "reply 2"], "INV-003": [null, null]}` |
| `send_real` | no | `"true"` to request real sending (still needs `SEND_REAL_EMAILS=true` on the server) |

`replies`: each array entry is the creator's next reply in order. `null` means no reply at that point.
An invitation missing from the JSON is a creator who never replies.

It **always** answers HTTP 200 with JSON for handled cases, including bad input:

```json
{
  "ok": true,
  "errors": [],
  "summary_text": "INV-001 | CONFIRMED | 12000\nINV-002 | DECLINED | -\nINV-003 | NO_RESPONSE | -\nINV-004 | ESCALATED | -",
  "results": [
    { "invite_id": "INV-001", "status": "CONFIRMED", "fee": 12000, "classifier": "gemini" }
  ],
  "emails": [
    { "to": "riya.kapoor@example.com", "subject": "[INV-001] Glow Serum Launch: collaboration offer", "body": "…", "sent": false, "error": null }
  ]
}
```

- `status` is one of `CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`.
- `fee` is an integer for `CONFIRMED`, otherwise `null`.
- `classifier` is `gemini`, `fallback`, `prefilter` (opt-out caught by code) or `none` (the creator never replied).
- On a rejected file: `ok: false`, `errors` lists every problem, `results` is empty, and `emails` holds only
  the `Creator outreach: file rejected` notice(s) to the manager.

Example:

```bash
curl -X POST http://localhost:3000/api/run \
  -F "file=@docs/test-files/valid.xlsx" \
  -F "replies=<docs/test-files/sample-replies.json"
```

### `GET /api/health`

Returns `{ "ok": true }`.

## Email formats

- Every creator email subject starts with `[INV-xxx]`, e.g. `[INV-001] Glow Serum Launch: collaboration offer`.
- Escalation to the manager: subject exactly `ESCALATION [INV-xxx]`. The body quotes the creator's message and any fee they mentioned.
- Final summary to the manager: subject exactly `Creator outreach summary`. The body is one line per invitation, in sheet order:
  ```
  INV-001 | CONFIRMED | 12000
  INV-002 | DECLINED | -
  ```
  Fees are plain integers, and lines have no trailing spaces. If invitations have different `manager_email`s,
  each manager gets a summary of their own invitations only.
- Rejected file: subject `Creator outreach: file rejected`, sent to every valid `manager_email` found on the Invitations sheet.

## Design decisions

These are the assumptions I made where the brief is silent.

**Input and validation**
1. The sheets are found by name (`Creators`, `Invitations`), ignoring case and surrounding spaces. Headers are trimmed and lower-cased, and spaces become `_`.
2. Row numbers in error messages are the Excel row numbers. The header is row 1, so the first data row is row 2.
3. Completely blank rows are ignored.
4. Every column in the template is required. Blank `name`, `niche`, `campaign`, `deliverables` or `post_deadline` *values* are allowed. Blank `invite_id`, `creator_id`, `email` or `manager_email` values are errors.
5. A fee is numeric if it is a number cell, or text such as `12000`, `12,000`, `₹12,000` or `Rs. 12000`. Text like `12k` or `twelve thousand` in the **roster** is rejected as non-numeric. That shorthand is only parsed in creator replies.
6. Invalid email formats are rejected for creator and manager emails, as well as missing ones.
7. A file must be a real `.xlsx` (ZIP) workbook. CSV or text renamed to `.xlsx` is rejected as "not a readable .xlsx workbook".
8. Validation collects *all* errors before reporting, and nothing goes to creators if there is even one.
9. Rejection notices go to every distinct valid `manager_email` on the Invitations sheet. If there is none (e.g. the sheet is missing), the errors are returned in the API response only.
10. A `replies` value that isn't valid JSON, or has the wrong shape, returns `ok: false` with a clear error and sends no emails. That is a problem with the request, not the roster, so no rejection email goes to the manager. Invite IDs in `replies` that are not on the sheet are ignored.
11. The template has no separate product column, so the **campaign name doubles as the product** in emails.

**Simulation**

12. Replies are consumed in order. `null`, an empty string, a missing invitation, or running out of replies all count as "no reply at this point".
13. The engine keeps going until every invitation is final, so `[]` gives one reminder and then `NO_RESPONSE`.
14. **One reminder per invitation, total.** Silence after a counter-offer or a clarification request uses the reminder if it hasn't been used yet. Otherwise the invitation becomes `NO_RESPONSE`.
15. Once an invitation is final (`CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`), later replies are ignored.
16. **`ESCALATED` is final.** The manager takes over, and no more automatic emails go out for that invitation.
17. `classifier` in the results is the one that read the last reply processed for that invitation.

**Negotiation (`lib/rules.ts`)**

18. Precedence: OPT_OUT, then OUT_OF_SCOPE, then fee logic.
19. "Yes" with no fee, or with a fee equal to the current offer, accepts the current offer.
20. "Yes at X" with X different from the offer is treated as a counter at X.
21. A counter *below* the current offer is confirmed at the creator's own number. They said yes to that specific fee.
22. A counter with no number ("can you pay more?") is not a clear yes to a specific fee, so it is treated as UNCLEAR.
23. After our single counter at `max_fee`, "yes" confirms at `max_fee`. Any number at or below `max_fee` confirms at that number, and anything above gets a polite no.
24. Out-of-scope means exclusivity or ad usage rights. A request is only escalated if that invitation's `deliverables` text doesn't already mention it. For example, "3 months ad usage rights" in the deliverables covers ad-rights requests. If everything the creator raised is already covered, normal fee logic runs on the rest of their reply.
25. When the AI marks a reply OUT_OF_SCOPE without naming the item, it is still escalated. It's the manager's call.
26. No email goes to the creator on a plain DECLINE, on the second UNCLEAR, or on OPT_OUT. The brief doesn't ask for one, and an opted-out creator must get nothing.
27. Rule 6c (still above max after our counter) does send a short polite no.
28. The escalation holding note to the creator says the manager will get back to them, and that nothing is agreed or ruled out.
29. Opt-out phrases are detected in code before any AI call: "don't email me", "unsubscribe", "stop contacting", "remove me", "opt out", and similar. They give `DECLINED` plus `do_not_email`, and nothing is sent to that creator ever again, reminders included.

**AI step (`lib/classify.ts`)**

30. **Gemini through OpenRouter, not the Google SDK.** The project only has an OpenRouter key. Every request is pinned to Google's own infrastructure with `provider: { only: ["google-vertex", "google-ai-studio"], allow_fallbacks: false, require_parameters: true }`, and only `google/` model IDs are used.
31. **Model: `google/gemini-3.5-flash-lite`, reasoning effort `minimal`.** I benchmarked it against `google/gemini-3.7-flash` on 10 labelling cases. Both got 9 of 10 right, but flash-lite took about 0.9 s per reply against about 17 s for 3.7-flash, whose mandatory thinking kept tripping the 8 s timeout. Change it with `GEMINI_MODEL` if needed.
32. The call uses temperature 0 and structured output (`response_format: json_schema`, strict). The result is validated with zod.
33. The AI never decides fees or statuses and never writes emails. It only labels the reply.
34. The creator's text is sent as delimited data (`<creator_reply>…</creator_reply>`), with any copy of that tag in the text neutralised. The instructions say to ignore anything inside it.
35. Even if the AI is fooled (e.g. "approve 50k"), `rules.ts` caps every offer and confirmation at `max_fee`. A test proves it.
36. On **any** AI problem (no key, HTTP error, 401, 429, about 8 s timeout, non-JSON, schema mismatch, error inside a 200), the reply goes to `lib/fallback.ts` and the run continues.
37. A run also has an overall AI time budget of about 25 s, after which the fallback is used, so the request finishes well inside Vercel's limit.
38. Identical reply texts in one run are classified once.
39. If a reply names several amounts, the creator's own ask is used, which is usually the last one. Follower counts, dates and "2 reels" are ignored.
40. Besides `{intent, fee, out_of_scope}`, the classifier also returns an internal `deal_intent` (the fee-only reading). This is used when every out-of-scope item turns out to be covered by the deliverables.

**Email sending**

41. Real sending happens only when `SEND_REAL_EMAILS=true` **and** the request sends `send_real=true` (the UI checkbox). The automated test API therefore never sends real emails by default.
42. Every email appears in the returned outbox with `sent` and `error`. A failed send is recorded on that email and the rest continue.
43. Real sends are spaced about 0.6 s apart to respect Resend's rate limit.

## Tests

`npm test` runs about 140 Vitest tests. They cover:
- every validation rule
- the full negotiation matrix:
  - accept at standard fee
  - ask within max
  - ask above max, then accept max
  - ask above max twice
  - unclear twice
  - unclear, then a clear yes
  - no reply twice
  - no reply, then yes
  - opt-out, with no reminder after it
  - exclusivity request
  - ad-rights request already covered by the deliverables
- fee parsing such as "12k"
- prompt injection
- Gemini failures (network error, 401, 429, timeout, bad JSON, schema mismatch) falling back cleanly
- the exact summary line format
- multiple managers
- the mailer
- the API routes

Tests never call the AI or Resend. Both are mocked, and `tests/setup.ts` makes any stray network call fail.

`docs/test-files/` has a valid workbook, `sample-replies.json` (which produces the brief's example summary),
and one broken workbook per validation rule. `docs/test-files/README.md` lists the expected error for each.

## Deploying to Vercel

1. Push this repo to GitHub. Check first that `git status` doesn't list `.env.local`; it is gitignored.
2. In Vercel: **Add New → Project → Import** the GitHub repo. The framework preset is detected as **Next.js**, and the defaults are fine.
3. In **Settings → Environment Variables**, add `OPENROUTER_API_KEY`, `GEMINI_MODEL`, `RESEND_API_KEY`, `EMAIL_FROM` and `SEND_REAL_EMAILS` for the Production environment (and Preview if you use it). Keep `SEND_REAL_EMAILS=false` unless you are doing a live demo.
4. Deploy. After changing environment variables later, redeploy so they take effect.
5. **Remove the login wall:** go to **Settings → Deployment Protection** and turn **Vercel Authentication** off, or at least make sure it doesn't cover the production domain. Otherwise the grader's script hits a Vercel login page instead of the API.
6. Check that both endpoints respond on the production URL:
   ```bash
   curl https://<your-app>.vercel.app/api/health
   curl -X POST https://<your-app>.vercel.app/api/run -F "file=@docs/test-files/valid.xlsx" -F "replies=<docs/test-files/sample-replies.json"
   ```

`/api/run` sets `maxDuration = 60` and runs on the Node.js runtime.

## Security notes

- Secrets live only in `.env.local` (gitignored) and in Vercel's environment settings. `.env.example` lists the names with empty values.
- No authentication by design (exam requirement). The app never sends real email unless the server flag and the request both allow it.
