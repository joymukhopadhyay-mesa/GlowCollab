# Glowleaf creator outreach

A small web app for Glowleaf Skincare's brand manager. Upload the creator roster (Excel), and the app
emails every invited creator, reads their replies, negotiates fees within the approved limits, escalates
anything outside the brief to the manager, and sends one summary when every invitation is settled.

- **Stack:** Next.js (App Router) + TypeScript, SheetJS, Gemini via OpenRouter (Google providers only), Resend, zod, Vitest.
- **No login.** A small dashboard (Simulate, Live campaigns, Setup) plus a JSON API.
- **Simulation mode (Phase 1):** creator replies are supplied with the request, and emails go to an outbox
  (nothing is sent unless you explicitly ask for it). This is what the automated grader uses (`POST /api/run`).
- **Live mode (Phase 2, optional):** real emails with Reply-To set to a Resend receiving address. Replies arrive
  through a signed webhook, a cron tick sends reminders, and state lives in Postgres. See [Live mode](#live-mode-phase-2).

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
| `DATABASE_URL` | *(live mode)* Postgres connection string (Neon pooled URL or Supabase pooler). If it's not set, live mode is disabled and the UI says so. |
| `INBOUND_ADDRESS` | *(live mode)* Your Resend receiving address. It is set as Reply-To on every creator email. |
| `RESEND_WEBHOOK_SECRET` | *(live mode)* The signing secret (`whsec_…`) of the Resend webhook for `email.received`. |
| `CRON_SECRET` | *(live mode)* Shared secret that cron-job.org sends to `/api/tick`. |
| `REMINDER_AFTER_MIN` | *(live mode, optional)* Minutes of silence before the one reminder. Default 30. |
| `NO_RESPONSE_AFTER_MIN` | *(live mode, optional)* Minutes of silence before NO_RESPONSE. Default 60. |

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
24. Out-of-scope means exclusivity, ad usage rights, or a change to the deliverables (see decision 53). Exclusivity and ad rights are only escalated if that invitation's `deliverables` text doesn't already mention them. For example, "3 months ad usage rights" in the deliverables covers ad-rights requests. If everything the creator raised is already covered, normal fee logic runs on the rest of their reply.
25. When the AI marks a reply OUT_OF_SCOPE without naming the item, it is still escalated. It's the manager's call.
26. No email goes to the creator on a plain DECLINE, on the second UNCLEAR, or on OPT_OUT. The brief doesn't ask for one, and an opted-out creator must get nothing.
27. Rule 6c (still above max after our counter) does send a short polite no. This is the only decline where the app writes to the creator, and its wording is fixed (see decision 55).
28. The escalation holding note to the creator says the manager will get back to them, and that nothing is agreed or ruled out.
29. Opt-out phrases are detected in code before any AI call: "don't email me", "unsubscribe", "stop contacting", "remove me", "opt out", and similar. They give `DECLINED` plus `do_not_email`, and nothing is sent to that creator ever again, reminders included. Abusive replies are treated the same way (decision 54).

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

## Live mode (Phase 2)

Live mode sits on top of simulation mode. `lib/rules.ts` and the `/api/run` response format are unchanged.

```
POST /api/live/campaigns ─► validate ─► store campaign + invitations ─► send offers (Reply-To: INBOUND_ADDRESS)
creator replies ─► Resend receiving ─► POST /api/inbound (signed) ─► fetch body ─► strip quotes ─► classify ─► rules ─► save ─► send next email
cron-job.org every ~5 min ─► POST /api/tick ─► reminder after 30 min / NO_RESPONSE after 60 min ─► summary once per campaign
```

| Piece | File |
| --- | --- |
| Orchestration (start, inbound, tick, summary) | `lib/live/engine.ts` |
| Storage interface + Postgres + in-memory (tests) | `lib/live/types.ts`, `lib/live/pgStore.ts`, `lib/live/memoryStore.ts` |
| Invite-ID and sender parsing, quote/signature stripping | `lib/live/inbound.ts` |
| Svix webhook signature check, cron auth | `lib/live/webhook.ts` |
| Env-driven wiring | `lib/live/config.ts`, `lib/live/deps.ts` |

### Live API

| Route | What it does |
| --- | --- |
| `POST /api/live/campaigns` | multipart `file` (.xlsx), optional `name`. Starts a live campaign. Invalid file: no campaign, zero creator emails, manager told. |
| `GET /api/live/campaigns` | List of campaigns with status counts |
| `GET /api/live/campaigns/:id` | Every invitation's state, plus the full message history |
| `POST /api/inbound` | Resend webhook (`email.received`). Signature verified on the raw body; returns **401** if invalid. |
| `POST` / `GET /api/tick` | Cron. Header `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret`). Returns **401** without it. |
| `POST /api/live/simulate-reply` | Feed a reply in without real inbound email (same cron header). JSON `{ "from", "subject", "text" }` |
| `GET /api/live/status` | Which live settings are configured. On/off flags only, never secret values. |

UI: **Live campaigns** (`/live`) lists campaigns and starts new ones. Each campaign page (`/live/:id`) shows every
invitation's status, current offer, flags, the next scheduled action, and its message history. **Setup** (`/setup`)
shows what's configured and the exact webhook and cron URLs to copy.

### Setting up live mode

1. **Database.** Create a Postgres database (a Neon project `glowleaf-outreach` already exists for this repo) and put its
   pooled connection string in `DATABASE_URL`. The tables are created automatically on first use.
2. **Sending domain.** Real creator emails need a verified Resend domain, because the test sender only reaches your own inbox.
   Set `EMAIL_FROM` to an address on it, e.g. `outreach@yourdomain.com`, and set `SEND_REAL_EMAILS=true`.
3. **Receiving address.** In Resend, turn on **Receiving** for a domain and add the MX record Resend shows you at your DNS provider.
   If the domain's root already receives email elsewhere, use a subdomain (e.g. `reply.yourdomain.com`) so existing mail isn't affected.
   Then choose an address on it, e.g. `creators@reply.yourdomain.com`, and set it as `INBOUND_ADDRESS`.
4. **Webhook.** Deploy first. Then in Resend go to **Webhooks → Add endpoint**, set the URL to `https://<your-app>.vercel.app/api/inbound`,
   and choose the event `email.received`. Copy the signing secret (`whsec_…`) into `RESEND_WEBHOOK_SECRET` and redeploy.
5. **Cron.** Generate a long random `CRON_SECRET`. The quickest way: create a cron-job.org API key (Console → Settings),
   put it in `.env.local` as `CRONJOB_API_KEY`, and run `npm run setup-cron`. Check runs with `npm run setup-cron -- --status`.
   Or create the job by hand on [cron-job.org](https://cron-job.org):
   - URL `https://<your-app>.vercel.app/api/tick`
   - schedule every 5 minutes
   - request method POST
   - advanced: header `Authorization: Bearer <CRON_SECRET>`
6. Add all of the above to the Vercel environment variables and redeploy. The **Setup** page should show every item as Ready.

Quick test before inbound email works:

```bash
curl -X POST https://<your-app>.vercel.app/api/live/simulate-reply \
  -H "Authorization: Bearer $CRON_SECRET" -H "Content-Type: application/json" \
  -d '{"from":"riya.kapoor@example.com","subject":"Re: [INV-001] Glow Serum Launch: collaboration offer","text":"Could you do 12k?"}'
```

### Live mode design decisions

44. **Matching a reply.** The invite ID comes from the subject (`[INV-xxx]`, also inside `Re:` / `Fwd:`). The sender must be that invitation's creator, otherwise the email is ignored. Without an ID, the reply is matched by sender email to their newest open invitation. If several campaigns reuse an invite ID, the newest one wins.
45. **Duplicates.** Each Resend email ID is processed once (`inbound_events` table). If processing fails, the key is released and the webhook returns 500, so Resend's retry can still succeed.
46. **Cleaning a reply.** Quoted history is cut at the earliest of: "On … wrote:", "Original Message", an Outlook From:/Sent: block, `-- ` signature, "Sent from my …", or "Get Outlook". Lines starting with `>` are dropped. If nothing is left, the reply is classified as unclear.
47. **Timing.** The clock starts when we send an email that waits for a reply (offer, counter or clarification). After `REMINDER_AFTER_MIN` the one reminder goes out, if it hasn't been used yet. NO_RESPONSE comes after `NO_RESPONSE_AFTER_MIN` from the same start. If the reminder went out late (e.g. the cron was down), the creator still gets the full gap after it.
48. **Replies to final invitations** (confirmed, declined, escalated, opted out) are stored in the history but change nothing.
49. **Summary.** "Creator outreach summary" is sent exactly once per campaign. An atomic database update claims it only when every invitation is final. Both the tick and the inbound handler try, so it goes out as soon as the last invitation settles.
50. **Concurrency.** Each invitation row has a version number. A webhook and a tick touching the same invitation can't both apply a step; the loser re-reads and re-checks.
51. **Sending in live mode** still requires `SEND_REAL_EMAILS=true`. Otherwise every email is stored as "recorded" (useful for a dry run). Only creator emails carry Reply-To; manager emails (escalation, summary) don't.
52. **Security.** The webhook is verified with the Svix scheme (HMAC-SHA256 over `id.timestamp.body`, ±5 minutes). A test checks that it agrees with Resend's own SDK verifier. The cron secret is compared in constant time. `/api/live/status` and the Setup page show only on/off flags.

### Added after the real end-to-end test

53. **A request to change the deliverables is escalated, never confirmed.** In the live test, a creator replied "can we do 1 reel and 1 story but in 12000" to an offer of 1 Reel and 2 Stories. The app confirmed ₹12,000 with a confirmation email that still listed the original deliverables, so each side believed something different. The brief only names exclusivity and ad rights, so the app was only negotiating the fee. Now:
    - The classifier sees the invitation's offered deliverables, as delimited data, and labels fewer, more or different reels/stories/posts/platforms as `deliverables_change`.
    - A deterministic code check (`lib/deliverables.ts`) also flags a reply whose reel/story/post counts differ from the offer, or that says "skip / no / instead of / swap …". This works as a safety net even if the AI misses it, and without the AI at all.
    - The rules treat `deliverables_change` like exclusivity: status ESCALATED, an `ESCALATION [INV-xxx]` email to the manager, and a neutral holding note to the creator. It can never count as "covered by the deliverables".
    - Simply restating the offered deliverables ("yes to the 1 reel and 2 stories at 12k") is not a change and is negotiated normally.
    - Changes to the posting deadline are not treated as out of scope.
    - **The AI's label needs corroboration.** Quoting a price for one item ("I charge 20k for a Reel") is a fee counter, not a request to change the work, but Gemini flagged it as a deliverables change in about 3 of 4 runs (found by the supplied test case TC-04). The AI's `deliverables_change` is now kept only if the reply also shows a count mismatch or a change word (only, instead, swap, skip, extra, different, fewer, ...). Otherwise it is dropped and the reply is negotiated as a normal fee counter.

54. **An abusive reply is an opt-out.** In the second live test a creator answered the offer with "fuck off". It was recorded as a plain DECLINED, so the creator could still have received later emails (for example a reminder, if the campaign had other open invitations). Now an abusive reply is handled exactly like "don't email me": status DECLINED, `do_not_email` set, nothing more is ever sent to that creator, and it beats everything else in the same reply (a fee, an exclusivity request).
    - **Code first.** `lib/prefilter.ts` flags abuse aimed at the sender: "fuck off" (including "f*** off", "fck off"), "go to hell", "piss off", "get lost", "screw you", "shut up", "up yours", "you are scammers / idiots / pathetic" and similar. This runs before any AI call, so it works without the AI.
    - **AI second.** The classifier prompt says that an insulting, threatening or "go away" reply is `OPT_OUT`, which catches abuse that no fixed list would ("you lot are a waste of space").
    - **Swearing for emphasis is not abuse.** "Fuck yeah, 12k works!", "holy shit that's a great rate" and "your offer is garbage, can you do 14k?" are negotiated normally. The code patterns are narrow on purpose and need the abuse to be aimed at the sender. Phrases like "damn you're generous", "I can't shut up about your serum" and "I'll go away for the weekend" are tested as not abusive.
    - **No manager alert.** The manager sees it as `DECLINED` in the summary, like any other opt-out.

55. **Decline email wording.** After a creator asks above the approved maximum twice, the creator gets this (subject `[INV-xxx] <campaign>: thank you`), with the creator's name and the invitation's `max_fee` filled in:

    ```
    Hi <creator name>,

    Thanks so much for your reply. Our budget for this campaign tops out at ₹<max_fee>, so we'll have to pass this time.

    We hope to collaborate on something soon.

    Best,
    Team Glowleaf
    ```

    It is used only in that case, because it explains a budget limit. When a creator declines on their own, or stays unclear twice, no email goes out, as before. The maximum shown is the one already offered in our counter, never a higher number.

## Tests

`npm test` runs about 170 Vitest tests. They cover:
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

Live mode has its own tests:
- reply parsing and quote stripping
- webhook signature checks, including a match against Resend's SDK
- cron authentication
- reminder and no-response timing
- full engine flows on the in-memory store with a fake clock:
  - start, reply, and the summary sent exactly once
  - duplicate deliveries
  - the wrong sender
  - matching by email when the subject has no invite ID
  - reminders at 30 minutes and NO_RESPONSE at 60
  - silence after a counter
  - opt-out
  - escalation
  - a fooled AI
  - retry after a failure
  - concurrent updates

Tests never call the AI, Resend or the database. They are mocked, and `tests/setup.ts` makes any stray network call fail.

`docs/test-files/` has a valid workbook, `sample-replies.json` (which produces the brief's example summary),
and one broken workbook per validation rule. `docs/test-files/README.md` lists the expected error for each.

## Deploying to Vercel

1. Push this repo to GitHub. Check first that `git status` doesn't list `.env.local`; it is gitignored.
2. In Vercel: **Add New → Project → Import** the GitHub repo. The framework preset is detected as **Next.js**, and the defaults are fine.
3. In **Settings → Environment Variables**, add `OPENROUTER_API_KEY`, `GEMINI_MODEL`, `RESEND_API_KEY`, `EMAIL_FROM` and `SEND_REAL_EMAILS` for the Production environment (and Preview if you use it). Keep `SEND_REAL_EMAILS=false` unless you are doing a live demo. For live mode, also add `DATABASE_URL`, `INBOUND_ADDRESS`, `RESEND_WEBHOOK_SECRET`, `CRON_SECRET` and, optionally, `REMINDER_AFTER_MIN` and `NO_RESPONSE_AFTER_MIN`.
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
