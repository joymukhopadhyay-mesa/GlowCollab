import { describe, expect, it } from "vitest";
import { parseWorkbook } from "@/lib/parse";
import { validateWorkbook } from "@/lib/validate";
import { BROKEN_CASES, buildSheets, buildWorkbook, baseCreators, baseInvitations, CREATOR_HEADERS } from "./fixtures";
import { runCampaign } from "@/lib/run";

const validate = (bytes: Uint8Array) => validateWorkbook(parseWorkbook(bytes));

describe("validation: valid file", () => {
  it("accepts the base workbook", () => {
    const v = validate(buildWorkbook());
    expect(v.ok).toBe(true);
    expect(v.errors).toEqual([]);
    expect(v.data?.invitations.map((i) => i.invite_id)).toEqual(["INV-001", "INV-002", "INV-003", "INV-004"]);
    expect(v.data?.creators.get("C001")?.max_fee).toBe(14000);
  });

  it("accepts the provided template file shape (fees as text with commas, dates as dates)", () => {
    const bytes = buildWorkbook({
      creators: baseCreators.map((c, i) => (i === 0 ? { ...c, standard_fee: "10,000", max_fee: "₹14,000" } : c)),
    });
    const v = validate(bytes);
    expect(v.ok).toBe(true);
    expect(v.data?.creators.get("C001")).toMatchObject({ standard_fee: 10000, max_fee: 14000 });
  });

  it("ignores header case/spacing and blank rows", () => {
    const headers = CREATOR_HEADERS.map((h) => ` ${h.toUpperCase()} `);
    const bytes = buildSheets({
      Creators: [headers, ...baseCreators.map((c) => CREATOR_HEADERS.map((h) => c[h] ?? null)), [null, null, null]],
      Invitations: [
        Object.keys(baseInvitations[0]),
        ...baseInvitations.map((i) => Object.values(i)),
      ],
    });
    expect(validate(bytes).ok).toBe(true);
  });
});

describe("validation: every rule", () => {
  for (const c of BROKEN_CASES) {
    it(`rejects: ${c.rule}`, () => {
      const v = validate(c.build());
      expect(v.ok).toBe(false);
      expect(v.errors).toContain(c.expectedError);
    });
  }

  it("collects every error, not just the first", () => {
    const bytes = buildWorkbook({
      creators: baseCreators.map((c) => (c.creator_id === "C002" ? { ...c, email: null, max_fee: "abc" } : c)),
      invitations: baseInvitations.map((i) => (i.invite_id === "INV-004" ? { ...i, creator_id: "C099", manager_email: null } : i)),
    });
    const v = validate(bytes);
    expect(v.errors).toEqual(
      expect.arrayContaining([
        "Creators row 3 (C002): email is missing",
        'Creators row 3 (C002): max_fee "abc" is not a number',
        "Invitations row 5 (INV-004): creator C099 is not on the Creators sheet",
        "Invitations row 5 (INV-004): manager_email is missing",
      ]),
    );
  });

  it("treats empty or missing input as unreadable", () => {
    expect(validate(new Uint8Array()).errors).toEqual(["The uploaded file is not a readable .xlsx workbook"]);
    expect(validateWorkbook(parseWorkbook(null)).ok).toBe(false);
    // ZIP signature but garbage inside
    expect(validate(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5])).ok).toBe(false);
  });
});

describe("validation failure = zero creator emails + manager notice", () => {
  for (const c of BROKEN_CASES) {
    it(`no creator email for: ${c.rule}`, async () => {
      const res = await runCampaign(c.build(), {}, { env: {} });
      expect(res.ok).toBe(false);
      expect(res.results).toEqual([]);
      expect(res.summary_text).toBe("");
      expect(res.errors).toContain(c.expectedError);
      expect(res.emails.every((e) => e.subject === "Creator outreach: file rejected")).toBe(true);
      expect(res.emails.some((e) => e.subject.startsWith("[INV-"))).toBe(false);
    });
  }

  it("emails the manager with the specific errors", async () => {
    const res = await runCampaign(BROKEN_CASES.find((c) => c.file === "unknown-creator.xlsx")!.build(), {}, { env: {} });
    expect(res.emails).toHaveLength(1);
    expect(res.emails[0].to).toBe("manager@example.com");
    expect(res.emails[0].subject).toBe("Creator outreach: file rejected");
    expect(res.emails[0].body).toContain("Invitations row 4 (INV-003): creator C009 is not on the Creators sheet");
    expect(res.emails[0].sent).toBe(false);
  });

  it("sends no notice when there is no valid manager email", async () => {
    const res = await runCampaign(new TextEncoder().encode("hello"), {}, { env: {} });
    expect(res.ok).toBe(false);
    expect(res.emails).toEqual([]);
  });
});
