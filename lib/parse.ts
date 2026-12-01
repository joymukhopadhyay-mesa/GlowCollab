// Excel (.xlsx) -> plain rows. Pure, never throws, works in Node and the browser.
import * as XLSX from "xlsx";

export type CellValue = string | number | boolean | null;

export interface RawRow {
  /** Excel row number (header row is usually 1, so the first data row is 2). */
  row: number;
  values: Record<string, CellValue>;
}

export interface RawSheet {
  /** Sheet name exactly as it appears in the workbook. */
  name: string;
  /** Normalised header names (trimmed, lower-case, spaces -> underscores). */
  headers: string[];
  rows: RawRow[];
}

export type ParseResult =
  | { ok: true; sheetNames: string[]; sheets: Record<string, RawSheet> }
  | { ok: false; error: string };

export const UNREADABLE_FILE_ERROR = "The uploaded file is not a readable .xlsx workbook";

export function normaliseHeader(h: unknown): string {
  return String(h ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function cellValue(cell: XLSX.CellObject | undefined): CellValue {
  if (!cell || cell.v === undefined || cell.v === null) return null;
  switch (cell.t) {
    case "s": {
      const s = String(cell.v).trim();
      return s === "" ? null : s;
    }
    case "n": {
      const v = cell.v as number;
      const fmt = typeof cell.z === "string" ? cell.z : "";
      if (fmt && XLSX.SSF.is_date(fmt)) {
        const d = XLSX.SSF.parse_date_code(v);
        if (d) return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
      }
      return v;
    }
    case "b":
      return Boolean(cell.v);
    case "d": {
      const d = cell.v instanceof Date ? cell.v : new Date(String(cell.v));
      if (isNaN(d.getTime())) return null;
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    case "e":
    case "z":
      return null;
    default: {
      const s = String(cell.v).trim();
      return s === "" ? null : s;
    }
  }
}

function isZip(bytes: Uint8Array): boolean {
  // .xlsx files are ZIP archives: "PK\x03\x04"
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function readSheet(name: string, ws: XLSX.WorkSheet): RawSheet {
  const ref = ws["!ref"];
  if (!ref) return { name, headers: [], rows: [] };
  const range = XLSX.utils.decode_range(ref);
  const headers: string[] = [];
  for (let c = range.s.c; c <= range.e.c; c++) {
    headers.push(normaliseHeader(cellValue(ws[XLSX.utils.encode_cell({ r: range.s.r, c })])));
  }
  const rows: RawRow[] = [];
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const values: Record<string, CellValue> = {};
    let empty = true;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const key = headers[c - range.s.c];
      if (!key) continue;
      const v = cellValue(ws[XLSX.utils.encode_cell({ r, c })]);
      if (v !== null) empty = false;
      // First column with a given header wins.
      if (!(key in values) || values[key] === null) values[key] = v;
    }
    if (!empty) rows.push({ row: r + 1, values });
  }
  return { name, headers: headers.filter(Boolean), rows };
}

/** Parse workbook bytes. Returns a structured error instead of throwing. */
export function parseWorkbook(data: Uint8Array | ArrayBuffer | null | undefined): ParseResult {
  try {
    if (!data) return { ok: false, error: UNREADABLE_FILE_ERROR };
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length === 0 || !isZip(bytes)) return { ok: false, error: UNREADABLE_FILE_ERROR };
    const wb = XLSX.read(bytes, { type: "array", cellNF: true, cellDates: false, dense: false });
    if (!wb || !Array.isArray(wb.SheetNames) || wb.SheetNames.length === 0) {
      return { ok: false, error: UNREADABLE_FILE_ERROR };
    }
    const sheets: Record<string, RawSheet> = {};
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      if (ws) sheets[name] = readSheet(name, ws);
    }
    return { ok: true, sheetNames: wb.SheetNames.slice(), sheets };
  } catch {
    return { ok: false, error: UNREADABLE_FILE_ERROR };
  }
}

/** Find a sheet by name, ignoring case and surrounding spaces. */
export function findSheet(parsed: { sheets: Record<string, RawSheet> }, wanted: string): RawSheet | undefined {
  const target = wanted.trim().toLowerCase();
  for (const [name, sheet] of Object.entries(parsed.sheets)) {
    if (name.trim().toLowerCase() === target) return sheet;
  }
  return undefined;
}

/** Light helper for the UI: list invite IDs (in sheet order) without full validation. */
export function listInvitations(parsed: ParseResult): { invite_id: string; creator_id: string; row: number }[] {
  if (!parsed.ok) return [];
  const sheet = findSheet(parsed, "Invitations");
  if (!sheet) return [];
  return sheet.rows
    .map((r) => ({
      invite_id: r.values.invite_id == null ? "" : String(r.values.invite_id).trim(),
      creator_id: r.values.creator_id == null ? "" : String(r.values.creator_id).trim(),
      row: r.row,
    }))
    .filter((r) => r.invite_id !== "");
}
