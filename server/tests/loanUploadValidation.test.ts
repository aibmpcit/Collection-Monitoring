import { describe, expect, it } from "vitest";
import { nameKey, validateLoanUpload, type KnownMember, type UploadValidationContext } from "../src/services/loanUploadValidation.js";

const member = (overrides: Partial<KnownMember> = {}): KnownMember => ({
  cifKey: "MC-1", memberName: "Juan Dela Cruz", branchId: 2, status: "active", listed: true, ...overrides
});

function context(overrides: Partial<UploadValidationContext> = {}): UploadValidationContext {
  const listed = member();
  return {
    branchId: 2,
    branchLabel: id => (id === 3 ? "BR-3 - South" : "BR-2 - North"),
    masterActive: true,
    members: new Map([["mc-1", listed]]),
    masterByName: new Map([[nameKey(listed.memberName), listed]]),
    existingLoans: new Map(),
    today: "2026-12-15",
    ...overrides
  };
}

const row = (overrides: Record<string, unknown> = {}) => ({
  cifKey: "MC-1", loanAccountNo: "LN-1", memberName: "Juan Dela Cruz", loanType: "Salary",
  dateRelease: "2026-01-15", maturityDate: "2027-01-15", loanAmount: 50000, loanBalance: 32000,
  principalDue: 2500, interest: 350, penaltyDue: 120, otherCharges: 0, total: 2970, parAge: 15, ...overrides
});

const codes = (rows: Array<Record<string, unknown>>, ctx = context()) =>
  validateLoanUpload(rows, ctx).rows.map(result => result.issues.map(issue => issue.code));

describe("name matching", () => {
  it("ignores case, accents, punctuation and word order", () => {
    expect(nameKey("DELA CRUZ, Juan")).toBe(nameKey("juan dela cruz"));
    expect(nameKey("Peña, María")).toBe(nameKey("Maria Pena"));
    expect(nameKey("Juan D. Cruz")).not.toBe(nameKey("Juan Dela Cruz"));
  });
});

describe("upload validation", () => {
  it("passes a clean row with no issues", () => {
    const result = validateLoanUpload([row()], context());
    expect(result.rows[0]).toMatchObject({ level: null, issues: [], masterName: "Juan Dela Cruz" });
    expect(result.fileIssues).toEqual([]);
    expect(result.blockFile).toBe("");
  });

  it("flags missing and invalid required data as errors", () => {
    const [issues] = codes([row({ cifKey: "", loanAccountNo: "", loanType: "", dateRelease: "", maturityDate: "2026-02-30" })]);
    expect(issues).toEqual(expect.arrayContaining(["MISSING_MEMBER_CODE", "MISSING_ACCOUNT", "MISSING_PRODUCT", "BAD_RELEASE_DATE", "BAD_MATURITY_DATE"]));
  });

  it("rejects a maturity date before the release date, cells that are not numbers and negative amounts", () => {
    const [issues] = codes([row({ maturityDate: "2025-01-01", invalidFields: ["Loan Balance"], interest: -5 })]);
    expect(issues).toEqual(expect.arrayContaining(["MATURITY_BEFORE_RELEASE", "NOT_A_NUMBER", "NEGATIVE_AMOUNT"]));
  });

  it("holds every row of an account number that appears twice, naming the other row", () => {
    const result = validateLoanUpload([row({ row: 4 }), row({ row: 9 })], context());
    expect(result.rows.map(item => item.level)).toEqual(["error", "error"]);
    expect(result.rows[0].issues[0].message).toBe("Loan account LN-1 is also in row 9");
  });

  it("refuses an account number that belongs to another member or branch", () => {
    const ctx = context({ existingLoans: new Map([["ln-1", { loanAccountNo: "LN-1", cifKey: "MC-9", branchId: 2 }], ["ln-2", { loanAccountNo: "LN-2", cifKey: "MC-1", branchId: 3 }]]) });
    expect(codes([row(), row({ loanAccountNo: "LN-2" })], ctx)).toEqual([["ACCOUNT_OTHER_MEMBER"], ["ACCOUNT_OTHER_BRANCH"]]);
  });

  it("refuses members that are not in the master list, hinting at a member with the same name", () => {
    const result = validateLoanUpload([row({ cifKey: "MC-77" })], context());
    expect(result.rows[0].level).toBe("error");
    expect(result.rows[0].issues[0]).toMatchObject({
      code: "NOT_IN_MASTER_LIST", message: "Member code MC-77 is not in the master list; the name matches member MC-1"
    });
  });

  it("holds rows whose member is not in Members yet when the branch has no master list; uploads never add members", () => {
    const ctx = context({ masterActive: false, members: new Map(), masterByName: new Map() });
    const result = validateLoanUpload([row({ cifKey: "MC-77" })], ctx);
    expect(result.rows[0].level).toBe("error");
    expect(result.rows[0].issues).toEqual([expect.objectContaining({
      code: "MEMBER_NOT_FOUND", message: "Member MC-77 is not in Members yet. Add the member first, then retry this row."
    })]);
    // A known member is fine without a master list.
    expect(codes([row()], context({ masterActive: false }))[0]).toEqual([]);
  });

  it("treats members created by earlier uploads but never master-listed as not in the list", () => {
    const ctx = context({ members: new Map([["mc-1", member({ listed: false })]]) });
    expect(codes([row()], ctx)[0]).toEqual(["NOT_IN_MASTER_LIST"]);
  });

  it("holds a name that differs from the master list as a conflict, but not a reordered one", () => {
    const result = validateLoanUpload([row({ memberName: "Juan D. Cruz" }), row({ loanAccountNo: "LN-2", memberName: "DELA CRUZ, JUAN" })], context());
    expect(result.rows[0].level).toBe("conflict");
    expect(result.rows[0].issues.map(issue => issue.code)).toEqual(["CODE_NAME_VARIES", "NAME_MISMATCH"]);
    expect(result.rows[1].level).toBe("conflict"); // same code, two names in the file
    expect(result.rows[1].issues.map(issue => issue.code)).toEqual(["CODE_NAME_VARIES"]);
  });

  it("imports a member who is not active, with a warning", () => {
    const ctx = context({ members: new Map([["mc-1", member({ status: "resigned" })]]) });
    const result = validateLoanUpload([row()], ctx);
    expect(result.rows[0]).toMatchObject({ level: "warning", issues: [{ code: "MEMBER_NOT_ACTIVE", message: "Member is resigned in the master list" }] });
  });

  it("refuses a member that belongs to another branch even without a master list", () => {
    const ctx = context({ masterActive: false, members: new Map([["mc-1", member({ branchId: 3, listed: false })]]), masterByName: new Map() });
    const result = validateLoanUpload([row()], ctx);
    expect(result.rows[0].issues.map(issue => issue.code)).toEqual(["MEMBER_OTHER_BRANCH"]);
    expect(result.fileIssues[0].code).toBe("NO_MASTER_LIST");
  });

  it("warns about amounts and dates that look wrong", () => {
    const [issues] = codes([row({ total: 5000, loanBalance: 60000, principalDue: 70000, parAge: 0, maturityDate: "2026-12-01", dateRelease: "2027-01-01" })]);
    expect(issues).toEqual(expect.arrayContaining(["TOTAL_MISMATCH", "BALANCE_OVER_AMOUNT", "ARREARS_OVER_BALANCE", "DUE_WITHOUT_PAR", "FUTURE_RELEASE"]));
    expect(codes([row({ principalDue: 0, interest: 0, penaltyDue: 0, total: 0 })])[0]).toEqual(["PAR_WITHOUT_DUE"]);
    expect(codes([row({ maturityDate: "2026-12-01", principalDue: 0, interest: 0, penaltyDue: 0, total: 0, parAge: 0 })])[0]).toEqual(["MATURED_WITHOUT_PAR"]);
  });

  it("allows a peso of rounding in the total", () => {
    expect(codes([row({ total: 2970.8 })])[0]).toEqual([]);
  });

  it("refuses the whole file when most of its members belong to another branch", () => {
    const members = new Map(Array.from({ length: 6 }, (_, index) => [`mc-${index}`, member({ cifKey: `MC-${index}`, branchId: 3 })]));
    const rows = Array.from({ length: 6 }, (_, index) => row({ cifKey: `MC-${index}`, loanAccountNo: `LN-${index}` }));
    expect(validateLoanUpload(rows, context({ members })).blockFile).toMatch(/^6 of 6 known members/);
  });
});
