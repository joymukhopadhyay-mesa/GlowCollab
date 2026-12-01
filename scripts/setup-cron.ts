/**
 * Creates (or updates) the cron-job.org job that calls POST /api/tick every 5 minutes.
 * Reads CRONJOB_API_KEY and CRON_SECRET from .env.local and never prints either.
 *
 *   npm run setup-cron                    # create or update the job
 *   npm run setup-cron -- --status        # show the job and its recent runs
 *   TICK_URL=https://other.app/api/tick npm run setup-cron
 *
 * cron-job.org API: https://docs.cron-job.org/rest-api.html
 */
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

const API = "https://api.cron-job.org";
const TICK_URL = process.env.TICK_URL || "https://glowcollab.vercel.app/api/tick";
const TITLE = "Glowleaf outreach tick";
const STATUS_TEXT: Record<number, string> = {
  0: "not run yet",
  1: "OK",
  2: "DNS error",
  3: "could not connect",
  4: "HTTP error",
  5: "timeout",
  6: "too much data",
  7: "invalid URL",
  8: "internal error",
  9: "unknown failure",
  10: "challenge page",
};

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`Missing ${name} in .env.local`);
    process.exit(1);
  }
  return v;
}

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${need("CRONJOB_API_KEY")}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`cron-job.org ${method} ${path} -> HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

async function findJob(): Promise<any | undefined> {
  const { jobs = [] } = await api("GET", "/jobs");
  return jobs.find((j: any) => j.url === TICK_URL);
}

async function status() {
  const job = await findJob();
  if (!job) return console.log(`No job for ${TICK_URL} yet.`);
  console.log(`Job ${job.jobId} "${job.title}" enabled=${job.enabled}`);
  console.log(`  last: ${STATUS_TEXT[job.lastStatus] ?? job.lastStatus}, ${job.lastDuration ?? "-"} ms, at ${job.lastExecution ? new Date(job.lastExecution * 1000).toISOString() : "-"}`);
  console.log(`  next: ${job.nextExecution ? new Date(job.nextExecution * 1000).toISOString() : "-"}`);
  const { history = [] } = await api("GET", `/jobs/${job.jobId}/history`);
  for (const h of history.slice(0, 5)) {
    console.log(`  ${new Date(h.date * 1000).toISOString()}  HTTP ${h.httpStatus}  ${STATUS_TEXT[h.status] ?? h.status}  ${h.duration} ms`);
  }
}

async function setup() {
  const cronSecret = need("CRON_SECRET");
  const job = {
    url: TICK_URL,
    title: TITLE,
    enabled: true,
    saveResponses: true,
    requestMethod: 1, // POST
    requestTimeout: 30,
    schedule: {
      timezone: "UTC",
      expiresAt: 0,
      hours: [-1],
      mdays: [-1],
      months: [-1],
      wdays: [-1],
      minutes: [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55], // every 5 minutes
    },
    extendedData: { headers: { Authorization: `Bearer ${cronSecret}` }, body: "" },
    notification: { onFailure: true, onFailureCount: 3, onSuccess: false, onDisable: true },
  };
  const existing = await findJob();
  if (existing) {
    await api("PATCH", `/jobs/${existing.jobId}`, { job });
    console.log(`Updated job ${existing.jobId}: POST ${TICK_URL} every 5 minutes (header set from CRON_SECRET).`);
  } else {
    const { jobId } = await api("PUT", "/jobs", { job });
    console.log(`Created job ${jobId}: POST ${TICK_URL} every 5 minutes (header set from CRON_SECRET).`);
  }
}

(process.argv.includes("--status") ? status() : setup()).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
