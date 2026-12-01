/**
 * Phase 0 key check.
 *  1. One short text call to the Gemini model via OpenRouter (Google providers only).
 *  2. One tiny structured-output (JSON schema) call, the same shape lib/classify.ts uses.
 *  3. One read-only Resend call (list domains; sends nothing).
 * Prints PASS/FAIL per check, the model that ran, the reply and the cost. Never prints key values.
 *
 *   npm run check-keys
 */
import { config } from "dotenv";
import { Resend } from "resend";

config({ path: ".env.local", quiet: true });

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const GOOGLE_ONLY = { only: ["google-vertex", "google-ai-studio"], allow_fallbacks: false };

class StopError extends Error {}

function fail(name: string, msg: string): false {
  console.log(`FAIL  ${name}: ${msg}`);
  return false;
}

async function openrouter(body: Record<string, unknown>): Promise<any> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new StopError("OPENROUTER_API_KEY is not set");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, provider: GOOGLE_ONLY }),
      signal: AbortSignal.timeout(30000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (res.status === 402) throw new StopError(`402 out of credits: ${json?.error?.message ?? ""}`);
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const wait = 1000 * 2 ** attempt;
      console.log(`      ${res.status}, retrying in ${wait} ms...`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok || json?.error) {
      throw new Error(`${res.status}: ${json?.error?.message ?? res.statusText}`);
    }
    return json;
  }
}

function costOf(json: any): string {
  const c = json?.usage?.cost;
  return typeof c === "number" ? `$${c.toFixed(6)}` : "n/a";
}

async function checkText(model: string): Promise<boolean> {
  try {
    const json = await openrouter({
      model,
      temperature: 0,
      max_tokens: 200,
      messages: [{ role: "user", content: "Hello, who are you? Answer in one short sentence." }],
    });
    const text = String(json?.choices?.[0]?.message?.content ?? "").trim();
    console.log(`PASS  OpenRouter text call`);
    console.log(`      model ran: ${json.model}  provider: ${json.provider ?? "?"}  cost: ${costOf(json)}`);
    console.log(`      reply: ${text}`);
    return true;
  } catch (err) {
    if (err instanceof StopError) throw err;
    return fail("OpenRouter text call", (err as Error).message);
  }
}

async function checkStructured(model: string): Promise<boolean> {
  try {
    const json = await openrouter({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: "Classify the creator reply. Output JSON only." },
        { role: "user", content: "Sounds great, but can we do 12k?" },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "check",
          strict: true,
          schema: {
            type: "object",
            properties: {
              intent: { type: "string", enum: ["ACCEPT", "COUNTER", "DECLINE", "UNCLEAR"] },
              fee: { type: ["number", "null"] },
            },
            required: ["intent", "fee"],
            additionalProperties: false,
          },
        },
      },
    });
    const content = String(json?.choices?.[0]?.message?.content ?? "");
    const parsed = JSON.parse(content);
    console.log(`PASS  OpenRouter structured JSON call`);
    console.log(`      model ran: ${json.model}  provider: ${json.provider ?? "?"}  cost: ${costOf(json)}`);
    console.log(`      parsed: ${JSON.stringify(parsed)}`);
    return true;
  } catch (err) {
    if (err instanceof StopError) throw err;
    return fail("OpenRouter structured JSON call", (err as Error).message);
  }
}

async function checkResend(): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return fail("Resend", "RESEND_API_KEY is not set");
  try {
    const { data, error } = await new Resend(apiKey).domains.list();
    if (error) {
      if (/restricted/i.test(`${error.name} ${error.message}`)) {
        console.log(`PASS  Resend key valid (send-only/restricted)`);
        return true;
      }
      return fail("Resend", `${error.name}: ${error.message}`);
    }
    const domains = (data?.data ?? []).map((d) => `${d.name} (${d.status})`);
    console.log(`PASS  Resend: ${domains.length} domain(s)${domains.length ? ": " + domains.join(", ") : ""}`);
    return true;
  } catch (err) {
    return fail("Resend", (err as Error).message);
  }
}

async function main() {
  const model = process.env.GEMINI_MODEL || "google/gemini-3.5-flash-lite";
  let ok = true;
  try {
    ok = (await checkText(model)) && ok;
    ok = (await checkStructured(model)) && ok;
  } catch (err) {
    ok = fail("OpenRouter", (err as Error).message);
  }
  ok = (await checkResend()) && ok;
  process.exitCode = ok ? 0 : 1;
}

main();
