// Workbook builders shared by the tests and scripts/make-test-files.ts.
import * as XLSX from "xlsx";

export type Row = Record<string, string | number | null | undefined>;

export const CREATOR_HEADERS = ["creator_id", "name", "email", "niche", "standard_fee", "max_fee"];
export const INVITATION_HEADERS = ["invite_id", "creator_id", "campaign", "deliverables", "post_deadline", "manager_email"];

export const MANAGER = "manager@example.com";

export const baseCreators: Row[] = [
  { creator_id: "C001", name: "Riya Kapoor", email: "riya.kapoor@example.com", niche: "Skincare", standard_fee: 10000, max_fee: 14000 },
  { creator_id: "C002", name: "Arjun Mehta", email: "arjun.mehta@example.com", niche: "Lifestyle", standard_fee: 8000, max_fee: 12000 },
  { creator_id: "C003", name: "Sana Iqbal", email: "sana.iqbal@example.com", niche: "Beauty", standard_fee: 12000, max_fee: 15000 },
  { creator_id: "C004", name: "Kabir Rao", email: "kabir.rao@example.com", niche: "Wellness", standard_fee: 9000, max_fee: 11000 },
];

export const baseInvitations: Row[] = [
  { invite_id: "INV-001", creator_id: "C001", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: MANAGER },
  { invite_id: "INV-002", creator_id: "C002", campaign: "Glow Serum Launch", deliverables: "1 Reel and 2 Stories", post_deadline: "2026-12-15", manager_email: MANAGER },
  { invite_id: "INV-003", creator_id: "C003", campaign: "Glow Serum Launch", deliverables: "2 Reels", post_deadline: "2026-12-18", manager_email: MANAGER },
  { invite_id: "INV-004", creator_id: "C004", campaign: "Glow Serum Launch", deliverables: "1 Reel and 3 Stories", post_deadline: "2026-12-20", manager_email: MANAGER },
];

function aoa(headers: string[], rows: Row[]): unknown[][] {
  return [headers, ...rows.map((r) => headers.map((h) => (r[h] === undefined ? null : r[h])))];
}

/** Build an .xlsx file from raw arrays-of-rows per sheet. */
export function buildSheets(sheets: Record<string, unknown[][]>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  }
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Uint8Array(out);
}

export interface BuildOptions {
  creators?: Row[];
  invitations?: Row[];
  creatorHeaders?: string[];
  invitationHeaders?: string[];
  omitCreators?: boolean;
  omitInvitations?: boolean;
}

export function buildWorkbook(o: BuildOptions = {}): Uint8Array {
  const sheets: Record<string, unknown[][]> = {};
  if (!o.omitCreators) sheets.Creators = aoa(o.creatorHeaders ?? CREATOR_HEADERS, o.creators ?? baseCreators);
  if (!o.omitInvitations) sheets.Invitations = aoa(o.invitationHeaders ?? INVITATION_HEADERS, o.invitations ?? baseInvitations);
  if (Object.keys(sheets).length === 0) sheets.Sheet1 = [["nothing here"]];
  return buildSheets(sheets);
}

const withCreator = (id: string, patch: Row) => baseCreators.map((c) => (c.creator_id === id ? { ...c, ...patch } : c));
const withInvite = (id: string, patch: Row) => baseInvitations.map((i) => (i.invite_id === id ? { ...i, ...patch } : i));

export interface BrokenCase {
  file: string;
  rule: string;
  build: () => Uint8Array;
  /** An exact error message that validation must return. */
  expectedError: string;
}

export const BROKEN_CASES: BrokenCase[] = [
  {
    file: "missing-creators-sheet.xlsx",
    rule: "A sheet is missing (Creators)",
    build: () => buildWorkbook({ omitCreators: true }),
    expectedError: 'Workbook: the required sheet "Creators" is missing (sheets found: "Invitations")',
  },
  {
    file: "missing-invitations-sheet.xlsx",
    rule: "A sheet is missing (Invitations)",
    build: () => buildWorkbook({ omitInvitations: true }),
    expectedError: 'Workbook: the required sheet "Invitations" is missing (sheets found: "Creators")',
  },
  {
    file: "missing-column-max-fee.xlsx",
    rule: "A required column is missing (Creators.max_fee)",
    build: () => buildWorkbook({ creatorHeaders: CREATOR_HEADERS.filter((h) => h !== "max_fee") }),
    expectedError: 'Creators sheet: the required column "max_fee" is missing',
  },
  {
    file: "missing-column-manager-email.xlsx",
    rule: "A required column is missing (Invitations.manager_email)",
    build: () => buildWorkbook({ invitationHeaders: INVITATION_HEADERS.filter((h) => h !== "manager_email") }),
    expectedError: 'Invitations sheet: the required column "manager_email" is missing',
  },
  {
    file: "unknown-creator.xlsx",
    rule: "An invitation references a creator_id not on the Creators sheet",
    build: () => buildWorkbook({ invitations: withInvite("INV-003", { creator_id: "C009" }) }),
    expectedError: "Invitations row 4 (INV-003): creator C009 is not on the Creators sheet",
  },
  {
    file: "creator-missing-email.xlsx",
    rule: "A creator has no email",
    build: () => buildWorkbook({ creators: withCreator("C002", { email: null }) }),
    expectedError: "Creators row 3 (C002): email is missing",
  },
  {
    file: "creator-invalid-email.xlsx",
    rule: "A creator has an invalid email",
    build: () => buildWorkbook({ creators: withCreator("C002", { email: "arjun.at.example" }) }),
    expectedError: 'Creators row 3 (C002): email "arjun.at.example" is not a valid email address',
  },
  {
    file: "missing-manager-email.xlsx",
    rule: "An invitation has no manager_email",
    build: () => buildWorkbook({ invitations: withInvite("INV-002", { manager_email: null }) }),
    expectedError: "Invitations row 3 (INV-002): manager_email is missing",
  },
  {
    file: "invalid-manager-email.xlsx",
    rule: "An invitation has an invalid manager_email",
    build: () => buildWorkbook({ invitations: withInvite("INV-002", { manager_email: "manager-at-example" }) }),
    expectedError: 'Invitations row 3 (INV-002): manager_email "manager-at-example" is not a valid email address',
  },
  {
    file: "not-a-workbook.xlsx",
    rule: "The file is not a readable .xlsx",
    build: () => new TextEncoder().encode("creator_id,name,email\nC001,Riya,riya@example.com\n"),
    expectedError: "The uploaded file is not a readable .xlsx workbook",
  },
  {
    file: "no-invitations.xlsx",
    rule: "There are no invitations",
    build: () => buildWorkbook({ invitations: [] }),
    expectedError: "Invitations sheet: there are no invitations",
  },
  {
    file: "duplicate-invite-id.xlsx",
    rule: "Duplicate invite_id",
    build: () => buildWorkbook({ invitations: withInvite("INV-003", { invite_id: "INV-002" }) }),
    expectedError: "Invitations row 4 (INV-002): duplicate invite_id (already used on row 3)",
  },
  {
    file: "duplicate-creator-id.xlsx",
    rule: "Duplicate creator_id",
    build: () =>
      buildWorkbook({
        creators: [...baseCreators, { ...baseCreators[0], name: "Riya K (copy)", email: "riya2@example.com" }],
      }),
    expectedError: "Creators row 6 (C001): duplicate creator_id (already used on row 2)",
  },
  {
    file: "fee-not-numeric.xlsx",
    rule: "standard_fee is non-numeric",
    build: () => buildWorkbook({ creators: withCreator("C003", { standard_fee: "twelve thousand" }) }),
    expectedError: 'Creators row 4 (C003): standard_fee "twelve thousand" is not a number',
  },
  {
    file: "fee-not-positive.xlsx",
    rule: "max_fee is not positive",
    build: () => buildWorkbook({ creators: withCreator("C004", { standard_fee: 0, max_fee: -5 }) }),
    expectedError: "Creators row 5 (C004): max_fee must be a positive number (got -5)",
  },
  {
    file: "max-below-standard.xlsx",
    rule: "max_fee is less than standard_fee",
    build: () => buildWorkbook({ creators: withCreator("C001", { standard_fee: 15000, max_fee: 12000 }) }),
    expectedError: "Creators row 2 (C001): max_fee 12000 is less than standard_fee 15000",
  },
];

/** Replies that produce the brief's example summary with the base workbook. */
export const SAMPLE_REPLIES: Record<string, (string | null)[]> = {
  "INV-001": ["Thanks! Could you do 12k?"],
  "INV-002": ["Sorry, not interested this time."],
  "INV-003": [null, null],
  "INV-004": ["Happy to do it at your fee, but I'd want exclusivity terms and ad usage rights discussed first."],
};

export const SAMPLE_SUMMARY = [
  "INV-001 | CONFIRMED | 12000",
  "INV-002 | DECLINED | -",
  "INV-003 | NO_RESPONSE | -",
  "INV-004 | ESCALATED | -",
].join("\n");
