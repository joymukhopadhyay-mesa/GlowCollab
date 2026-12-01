// Whole-file validation. Collects EVERY problem as a plain sentence naming sheet, row and ID.
import type { Creator, Invitation } from "./types";
import { findSheet, type CellValue, type ParseResult, type RawSheet } from "./parse";

export const CREATOR_COLUMNS = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"] as const;
export const INVITATION_COLUMNS = [
  "invite_id",
  "creator_id",
  "campaign",
  "deliverables",
  "post_deadline",
  "manager_email",
] as const;

export interface ValidData {
  creators: Map<string, Creator>;
  invitations: Invitation[];
}

export type ValidationResult =
  | { ok: true; errors: []; data: ValidData; managerEmails: string[] }
  | { ok: false; errors: string[]; data: null; managerEmails: string[] };

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isValidEmail(v: unknown): v is string {
  return typeof v === "string" && EMAIL_RE.test(v.trim());
}

function str(v: CellValue | undefined): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

/** Accepts numbers, or text like "12000", "12,000", "₹12,000", "Rs. 12000". Returns NaN otherwise. */
export function toNumber(v: CellValue | undefined): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const m = v.trim().match(/^(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?\s*(?:\/-)?$/i);
  if (!m) return NaN;
  return Number(m[1].replace(/,/g, "") + (m[2] ?? ""));
}

function label(sheet: string, row: number, id: string): string {
  return id ? `${sheet} row ${row} (${id})` : `${sheet} row ${row}`;
}

function missingColumns(sheet: RawSheet, required: readonly string[]): string[] {
  return required.filter((c) => !sheet.headers.includes(c));
}

/** Distinct, valid manager emails found anywhere on the Invitations sheet (used for rejection notices). */
export function collectManagerEmails(parsed: ParseResult): string[] {
  if (!parsed.ok) return [];
  const sheet = findSheet(parsed, "Invitations");
  if (!sheet) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of sheet.rows) {
    const e = str(r.values.manager_email);
    if (isValidEmail(e) && !seen.has(e.toLowerCase())) {
      seen.add(e.toLowerCase());
      out.push(e);
    }
  }
  return out;
}

export function validateWorkbook(parsed: ParseResult): ValidationResult {
  if (!parsed.ok) return { ok: false, errors: [parsed.error], data: null, managerEmails: [] };

  const errors: string[] = [];
  const managerEmails = collectManagerEmails(parsed);
  const creatorsSheet = findSheet(parsed, "Creators");
  const invitesSheet = findSheet(parsed, "Invitations");
  const found = parsed.sheetNames.length ? parsed.sheetNames.map((n) => `"${n}"`).join(", ") : "none";

  if (!creatorsSheet) errors.push(`Workbook: the required sheet "Creators" is missing (sheets found: ${found})`);
  if (!invitesSheet) errors.push(`Workbook: the required sheet "Invitations" is missing (sheets found: ${found})`);

  const creatorColsMissing = creatorsSheet ? missingColumns(creatorsSheet, CREATOR_COLUMNS) : [];
  const inviteColsMissing = invitesSheet ? missingColumns(invitesSheet, INVITATION_COLUMNS) : [];
  for (const c of creatorColsMissing) errors.push(`Creators sheet: the required column "${c}" is missing`);
  for (const c of inviteColsMissing) errors.push(`Invitations sheet: the required column "${c}" is missing`);

  // ---- Creators rows ----
  const creators = new Map<string, Creator>();
  const creatorFirstRow = new Map<string, number>();
  if (creatorsSheet && creatorColsMissing.length === 0) {
    for (const r of creatorsSheet.rows) {
      const v = r.values;
      const id = str(v.creator_id);
      const where = label("Creators", r.row, id);
      let rowOk = true;

      if (!id) {
        errors.push(`${where}: creator_id is missing`);
        rowOk = false;
      } else if (creatorFirstRow.has(id)) {
        errors.push(`${where}: duplicate creator_id (already used on row ${creatorFirstRow.get(id)})`);
        rowOk = false;
      } else {
        creatorFirstRow.set(id, r.row);
      }

      const email = str(v.email);
      if (!email) {
        errors.push(`${where}: email is missing`);
        rowOk = false;
      } else if (!isValidEmail(email)) {
        errors.push(`${where}: email "${email}" is not a valid email address`);
        rowOk = false;
      }

      const fees: Record<"standard_fee" | "max_fee", number> = { standard_fee: NaN, max_fee: NaN };
      for (const col of ["standard_fee", "max_fee"] as const) {
        const raw = v[col];
        if (raw === null || raw === undefined || str(raw) === "") {
          errors.push(`${where}: ${col} is missing`);
          rowOk = false;
          continue;
        }
        const n = toNumber(raw);
        if (Number.isNaN(n)) {
          errors.push(`${where}: ${col} "${str(raw)}" is not a number`);
          rowOk = false;
        } else if (n <= 0) {
          errors.push(`${where}: ${col} must be a positive number (got ${n})`);
          rowOk = false;
        } else {
          fees[col] = n;
        }
      }
      if (!Number.isNaN(fees.standard_fee) && !Number.isNaN(fees.max_fee) && fees.max_fee < fees.standard_fee) {
        errors.push(`${where}: max_fee ${fees.max_fee} is less than standard_fee ${fees.standard_fee}`);
        rowOk = false;
      }

      if (rowOk && id) {
        creators.set(id, {
          row: r.row,
          creator_id: id,
          name: str(v.name),
          email,
          niche: str(v.niche),
          standard_fee: fees.standard_fee,
          max_fee: fees.max_fee,
        });
      }
    }
  }

  // ---- Invitations rows ----
  const invitations: Invitation[] = [];
  const inviteFirstRow = new Map<string, number>();
  if (invitesSheet && inviteColsMissing.length === 0) {
    if (invitesSheet.rows.length === 0) {
      errors.push(`Invitations sheet: there are no invitations`);
    }
    for (const r of invitesSheet.rows) {
      const v = r.values;
      const id = str(v.invite_id);
      const where = label("Invitations", r.row, id);

      if (!id) {
        errors.push(`${where}: invite_id is missing`);
      } else if (inviteFirstRow.has(id)) {
        errors.push(`${where}: duplicate invite_id (already used on row ${inviteFirstRow.get(id)})`);
      } else {
        inviteFirstRow.set(id, r.row);
      }

      const creatorId = str(v.creator_id);
      if (!creatorId) {
        errors.push(`${where}: creator_id is missing`);
      } else if (creatorsSheet && creatorColsMissing.length === 0 && !creatorFirstRow.has(creatorId)) {
        errors.push(`${where}: creator ${creatorId} is not on the Creators sheet`);
      }

      const mgr = str(v.manager_email);
      if (!mgr) {
        errors.push(`${where}: manager_email is missing`);
      } else if (!isValidEmail(mgr)) {
        errors.push(`${where}: manager_email "${mgr}" is not a valid email address`);
      }

      invitations.push({
        row: r.row,
        invite_id: id,
        creator_id: creatorId,
        campaign: str(v.campaign),
        deliverables: str(v.deliverables),
        post_deadline: str(v.post_deadline),
        manager_email: mgr,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors, data: null, managerEmails };
  return { ok: true, errors: [], data: { creators, invitations }, managerEmails };
}
