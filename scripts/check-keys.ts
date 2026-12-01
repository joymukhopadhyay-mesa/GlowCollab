/**
 * Phase 0 key check. Makes ONE minimal Gemini call and ONE read-only Resend call
 * (list domains, sends nothing). Prints PASS/FAIL per service. Never prints key values.
 *
 *   npm run check-keys
 */
import { config } from "dotenv";
import { GoogleGenAI } from "@google/genai";
import { Resend } from "resend";

config({ path: ".env.local" });

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

async function checkGemini(): Promise<boolean> {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL;
  if (!apiKey) return fail("Gemini", "GEMINI_API_KEY is not set");
  if (!model) return fail("Gemini", "GEMINI_MODEL is not set");
  try {
    const ai = new GoogleGenAI({ apiKey });
    const res = await ai.models.generateContent({
      model,
      contents: "Reply with the single word: ok",
      config: { temperature: 0, maxOutputTokens: 20, httpOptions: { timeout: 15000 } },
    });
    const text = (res.text ?? "").trim();
    console.log(`PASS  Gemini (model ${model}) replied: ${JSON.stringify(text.slice(0, 40))}`);
    return true;
  } catch (err) {
    return fail("Gemini", describe(err));
  }
}

async function checkResend(): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return fail("Resend", "RESEND_API_KEY is not set");
  try {
    const resend = new Resend(apiKey);
    const { data, error } = await resend.domains.list();
    if (error) {
      // A send-only ("restricted") key is valid for sending but may not list domains.
      if (/restricted/i.test(`${error.name} ${error.message}`)) {
        console.log(`PASS  Resend key is valid but restricted to sending only (${error.message})`);
        return true;
      }
      return fail("Resend", `${error.name}: ${error.message}`);
    }
    const domains = (data?.data ?? []).map((d) => `${d.name} (${d.status})`);
    console.log(
      `PASS  Resend: ${domains.length} domain(s)${domains.length ? ": " + domains.join(", ") : " (test sender onboarding@resend.dev only)"}`,
    );
    return true;
  } catch (err) {
    return fail("Resend", describe(err));
  }
}

function fail(name: string, msg: string): false {
  console.log(`FAIL  ${name}: ${msg}`);
  return false;
}

async function main() {
  const g = await checkGemini();
  const r = await checkResend();
  process.exitCode = g && r ? 0 : 1;
}

main();
