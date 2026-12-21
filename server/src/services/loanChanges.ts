/**
 * What a loan upload changed on a loan that was already recorded. Every loan in the file is still
 * written (that marks it as confirmed by the latest upload); this only tells "changed" from
 * "unchanged" so the upload summary and its download show what actually moved.
 */

/** The loan's stored figures, as loaded before the upload (dates as YYYY-MM-DD). */
export type LoanSnapshot = {
  loan_type?: string | null;
  date_release?: string | null;
  maturity_date?: string | null;
  loan_amount?: number | string | null;
  loan_balance?: number | string | null;
  principal_due?: number | string | null;
  penalty_due?: number | string | null;
  interest?: number | string | null;
  other_charges?: number | string | null;
  total?: number | string | null;
  par_age?: number | string | null;
  status?: string | null;
};

/** The same figures from the uploaded row. */
export type LoanFigures = {
  loanType: string;
  dateRelease: string;
  maturityDate: string;
  loanAmount: number;
  loanBalance: number;
  principalDue: number;
  penaltyDue: number;
  interest: number;
  otherCharges: number;
  total: number;
  parAge: number;
  status: string;
};

export type LoanChange = { field: string; before: string | number; after: string | number };

type Kind = "money" | "number" | "text" | "date";
const FIELDS: Array<[keyof LoanFigures, keyof LoanSnapshot, string, Kind]> = [
  ["loanBalance", "loan_balance", "Loan balance", "money"],
  ["principalDue", "principal_due", "Principal arrears", "money"],
  ["interest", "interest", "Interest", "money"],
  ["penaltyDue", "penalty_due", "Fines", "money"],
  ["otherCharges", "other_charges", "Other charges", "money"],
  ["total", "total", "Total", "money"],
  ["parAge", "par_age", "PAR age", "number"],
  ["status", "status", "Status", "text"],
  ["loanType", "loan_type", "Loan product", "text"],
  ["loanAmount", "loan_amount", "Loan amount", "money"],
  ["dateRelease", "date_release", "Release date", "date"],
  ["maturityDate", "maturity_date", "Maturity date", "date"]
];

const cents = (value: unknown) => Math.round((Number(value) || 0) * 100);
const text = (value: unknown) => String(value ?? "").trim();
const day = (value: unknown) => text(value).slice(0, 10);

/** The fields whose value differs, in the order people read them (balance first). */
export function loanChanges(before: LoanSnapshot, after: LoanFigures): LoanChange[] {
  const changes: LoanChange[] = [];
  for (const [key, column, label, kind] of FIELDS) {
    const old = before[column];
    const next = after[key];
    if (kind === "money" || kind === "number") {
      if (cents(old) !== cents(next)) changes.push({ field: label, before: Number(old) || 0, after: Number(next) || 0 });
    } else if (kind === "date") {
      if (day(old) !== day(next)) changes.push({ field: label, before: day(old), after: day(next) });
    } else if (text(old).toLowerCase() !== text(next).toLowerCase()) {
      changes.push({ field: label, before: text(old), after: text(next) });
    }
  }
  return changes;
}

/** True when the snapshot holds the stored figures (a loan loaded from the database). */
export function hasSnapshot(loan: LoanSnapshot): boolean {
  return loan.loan_balance !== undefined && loan.total !== undefined && loan.par_age !== undefined;
}
