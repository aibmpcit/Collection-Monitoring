import { describe, expect, it } from "vitest";
import { hasSnapshot, loanChanges, type LoanSnapshot } from "../src/services/loanChanges.js";

const stored: LoanSnapshot = {
  loan_type: "Salary", date_release: "2026-01-01", maturity_date: "2026-12-01", loan_amount: "1000.00",
  loan_balance: "800.00", principal_due: "100.00", penalty_due: "0.00", interest: "10.00", other_charges: "0.00",
  total: "110.00", par_age: 30, status: "overdue"
};
const same = {
  loanType: "Salary", dateRelease: "2026-01-01", maturityDate: "2026-12-01", loanAmount: 1000, loanBalance: 800,
  principalDue: 100, penaltyDue: 0, interest: 10, otherCharges: 0, total: 110, parAge: 30, status: "overdue"
};

describe("loanChanges", () => {
  it("finds nothing when the upload repeats the stored figures (decimal strings, case, spaces)", () => {
    expect(loanChanges(stored, { ...same, loanType: " salary ", loanBalance: 800.001 })).toEqual([]);
  });

  it("lists each changed figure with before and after, balance first", () => {
    expect(loanChanges(stored, { ...same, parAge: 37, loanBalance: 750, maturityDate: "2027-01-01" })).toEqual([
      { field: "Loan balance", before: 800, after: 750 },
      { field: "PAR age", before: 30, after: 37 },
      { field: "Maturity date", before: "2026-12-01", after: "2027-01-01" }
    ]);
  });

  it("only trusts a snapshot loaded with the stored figures", () => {
    expect(hasSnapshot(stored)).toBe(true);
    expect(hasSnapshot({ loan_balance: "800.00" })).toBe(false);
  });
});
