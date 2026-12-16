import { identifierKey } from "./identifiers.js";

/**
 * Checks a branch's delinquent / past due upload before anything is saved.
 * - error: the row can't be imported as it is (missing or broken data, wrong member or branch).
 * - conflict: the row disagrees with the master list of members; it is held for someone to decide.
 * - warning: the row is imported, but something in it looks wrong.
 * Rows with an error or conflict are held and listed in the Upload issues tab.
 */
export type IssueLevel = "error" | "conflict" | "warning";

export interface UploadIssue {
  code: string;
  level: IssueLevel;
  message: string;
}

/** A member record matching a code in the file. `listed` means it came from the master list. */
export interface KnownMember {
  cifKey: string;
  memberName: string;
  branchId: number | null;
  status: string;
  listed: boolean;
}

export interface ExistingLoan {
  loanAccountNo: string;
  cifKey: string;
  branchId: number | null;
}

export interface UploadValidationContext {
  branchId: number;
  branchLabel: (branchId: number | null | undefined) => string;
  /** The branch has a master list, so every member must be on it. */
  masterActive: boolean;
  /** Members whose code appears in the file, keyed by identifierKey(code). */
  members: Map<string, KnownMember>;
  /** Master-listed members of the import branch, keyed by nameKey(name), for "did you mean" hints. */
  masterByName: Map<string, KnownMember>;
  /** Loans already stored whose account number appears in the file, keyed by identifierKey(account). */
  existingLoans: Map<string, ExistingLoan>;
  /** Today in the business time zone, YYYY-MM-DD. */
  today: string;
  /** The branch has no loans yet: this upload is its master list and adds the members it names. */
  firstUpload?: boolean;
}

export interface RowValidation {
  index: number;
  row: number;
  loanAccountNo: string;
  cifKey: string;
  memberName: string;
  /** The member's name on the master list, when it is there. */
  masterName: string;
  /** Worst level among the row's issues, or null when it has none. */
  level: IssueLevel | null;
  issues: UploadIssue[];
}

export interface UploadValidationResult {
  rows: RowValidation[];
  fileIssues: UploadIssue[];
  /** Set when the whole file must be refused (it belongs to another branch). */
  blockFile: string;
}

const LEVEL_RANK: Record<IssueLevel, number> = { warning: 1, conflict: 2, error: 3 };
export const MEMBER_STATUSES = ["active", "inactive", "resigned", "deceased"] as const;
const AMOUNT_FIELDS = [
  ["loanAmount", "Loan Amount"], ["loanBalance", "Loan Balance"], ["principalDue", "Principal Arrears"],
  ["interest", "Interest"], ["penaltyDue", "Fines"], ["otherCharges", "Other Charges"], ["total", "Total"]
] as const;

/** Names compared without case, accents, punctuation or word order: "DELA CRUZ, Juan" = "Juan Dela Cruz". */
export function nameKey(value: string) {
  return value
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]+/g, " ")
    .split(" ").filter(Boolean).sort().join(" ");
}

function isValidDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const text = (value: unknown) => String(value ?? "").trim();
const amount = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};
const peso = (value: number) => value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function worstLevel(issues: UploadIssue[]): IssueLevel | null {
  return issues.reduce<IssueLevel | null>((worst, issue) =>
    !worst || LEVEL_RANK[issue.level] > LEVEL_RANK[worst] ? issue.level : worst, null);
}

export function isHeld(level: IssueLevel | null) {
  return level === "error" || level === "conflict";
}

export function validateLoanUpload(rows: Array<Record<string, unknown>>, ctx: UploadValidationContext): UploadValidationResult {
  const fileIssues: UploadIssue[] = [];
  if (!ctx.masterActive && !ctx.firstUpload) {
    fileIssues.push({
      code: "NO_MASTER_LIST", level: "warning",
      message: `${ctx.branchLabel(ctx.branchId)} has no master list of members yet, so members were not checked against it.`
    });
  }

  // Where each account number and member code appears, for checks across rows.
  const accountRows = new Map<string, number[]>();
  const namesByCif = new Map<string, Set<string>>();
  rows.forEach((row, index) => {
    const account = identifierKey(text(row.loanAccountNo));
    if (account) accountRows.set(account, [...(accountRows.get(account) ?? []), index]);
    const cif = identifierKey(text(row.cifKey));
    const name = nameKey(text(row.memberName));
    if (cif && name) namesByCif.set(cif, (namesByCif.get(cif) ?? new Set()).add(name));
  });
  const rowNumber = (index: number) => {
    const fromFile = Number(rows[index]?.row ?? 0);
    return fromFile > 0 ? fromFile : index + 2;
  };

  let knownMembers = 0;
  let otherBranchMembers = 0;

  const results = rows.map((row, index): RowValidation => {
    const issues: UploadIssue[] = [];
    const add = (code: string, level: IssueLevel, message: string) => issues.push({ code, level, message });
    const cifKey = text(row.cifKey);
    const loanAccountNo = text(row.loanAccountNo);
    const memberName = text(row.memberName);
    const cif = identifierKey(cifKey);
    const account = identifierKey(loanAccountNo);
    const member = cif ? ctx.members.get(cif) : undefined;

    // Required data.
    if (!cifKey) add("MISSING_MEMBER_CODE", "error", "Member code is blank");
    if (!loanAccountNo) add("MISSING_ACCOUNT", "error", "Loan account number is blank");
    if (!memberName && !member) add("MISSING_NAME", "error", "Member name is blank");
    if (!text(row.loanType)) add("MISSING_PRODUCT", "error", "Loan product is blank");
    const release = text(row.dateRelease);
    const maturity = text(row.maturityDate);
    if (!isValidDay(release)) add("BAD_RELEASE_DATE", "error", "Release date is missing or not a valid date");
    if (!isValidDay(maturity)) add("BAD_MATURITY_DATE", "error", "Maturity date is missing or not a valid date");
    if (isValidDay(release) && isValidDay(maturity) && maturity < release) {
      add("MATURITY_BEFORE_RELEASE", "error", `Maturity date (${maturity}) is before the release date (${release})`);
    }
    const invalidFields = Array.isArray(row.invalidFields) ? row.invalidFields.map(text).filter(Boolean) : [];
    for (const field of invalidFields) add("NOT_A_NUMBER", "error", `${field} is not a number`);
    for (const [field, label] of AMOUNT_FIELDS) {
      if (amount(row[field]) < 0) add("NEGATIVE_AMOUNT", "error", `${label} is negative`);
    }
    if (amount(row.parAge) < 0) add("NEGATIVE_AMOUNT", "error", "PAR Age is negative");

    // Across rows and against stored loans.
    const sameAccount = account ? accountRows.get(account) ?? [] : [];
    if (sameAccount.length > 1) {
      const others = sameAccount.filter(other => other !== index).map(rowNumber);
      add("DUPLICATE_ACCOUNT", "error", `Loan account ${loanAccountNo} is also in row ${others.join(", ")}`);
    }
    const existing = account ? ctx.existingLoans.get(account) : undefined;
    if (existing && cif && identifierKey(existing.cifKey) !== cif) {
      add("ACCOUNT_OTHER_MEMBER", "error", `Loan account ${loanAccountNo} already belongs to member ${existing.cifKey}`);
    } else if (existing?.branchId && existing.branchId !== ctx.branchId) {
      add("ACCOUNT_OTHER_BRANCH", "error", `Loan account ${loanAccountNo} belongs to ${ctx.branchLabel(existing.branchId)}`);
    }
    if (cif && (namesByCif.get(cif)?.size ?? 0) > 1) {
      add("CODE_NAME_VARIES", "conflict", `Member code ${cifKey} has different names in this file`);
    }

    // Against the member records and the master list.
    if (member) {
      knownMembers += 1;
      if (member.branchId && member.branchId !== ctx.branchId) {
        otherBranchMembers += 1;
        add("MEMBER_OTHER_BRANCH", "error", `Member ${member.cifKey} belongs to ${ctx.branchLabel(member.branchId)}`);
      }
    }
    // Only a branch's first upload (its master list) adds members; later uploads hold unknown codes.
    // With a master list, "not in the master list" below already covers an unknown code.
    if (cif && !member && !ctx.masterActive && !ctx.firstUpload) {
      add("MEMBER_NOT_FOUND", "error", `Member ${cifKey} is not in Members yet. Add the member first, then retry this row.`);
    }
    if (ctx.masterActive && cif) {
      if (!member?.listed) {
        const lookalike = memberName ? ctx.masterByName.get(nameKey(memberName)) : undefined;
        add("NOT_IN_MASTER_LIST", "error", `Member code ${cifKey} is not in the master list${lookalike ? `; the name matches member ${lookalike.cifKey}` : ""}`);
      } else {
        if (memberName && nameKey(memberName) !== nameKey(member.memberName)) {
          add("NAME_MISMATCH", "conflict", `Name "${memberName}" does not match the master list ("${member.memberName}")`);
        }
        if (member.status && member.status !== "active") {
          add("MEMBER_NOT_ACTIVE", "warning", `Member is ${member.status} in the master list`);
        }
      }
    }

    // Amounts and dates that look wrong but don't stop the import.
    const due = amount(row.principalDue) + amount(row.interest) + amount(row.penaltyDue) + amount(row.otherCharges);
    const total = amount(row.total);
    if (total > 0 && Math.abs(total - due) > 1) {
      add("TOTAL_MISMATCH", "warning", `Total ${peso(total)} is not arrears + interest + fines + other charges (${peso(due)})`);
    }
    const loanAmount = amount(row.loanAmount);
    const balance = amount(row.loanBalance);
    if (loanAmount > 0 && balance > loanAmount) add("BALANCE_OVER_AMOUNT", "warning", "Loan balance is more than the loan amount");
    if (balance > 0 && amount(row.principalDue) > balance) add("ARREARS_OVER_BALANCE", "warning", "Principal arrears are more than the loan balance");
    const parAge = amount(row.parAge);
    if (parAge > 0 && due === 0 && total === 0) add("PAR_WITHOUT_DUE", "warning", "PAR age is above 0 but nothing is due");
    if (parAge === 0 && amount(row.principalDue) > 0) add("DUE_WITHOUT_PAR", "warning", "Principal arrears are above 0 but PAR age is 0");
    if (isValidDay(maturity) && maturity < ctx.today && parAge === 0) add("MATURED_WITHOUT_PAR", "warning", "Loan has matured but PAR age is 0");
    if (isValidDay(release) && release > ctx.today) add("FUTURE_RELEASE", "warning", "Release date is in the future");

    return {
      index, row: rowNumber(index), loanAccountNo, cifKey, memberName,
      masterName: member?.listed ? member.memberName : "",
      level: worstLevel(issues), issues
    };
  });

  // A file whose members mostly belong elsewhere was uploaded under the wrong branch.
  const blockFile = otherBranchMembers >= 5 && otherBranchMembers / Math.max(knownMembers, 1) > 0.5
    ? `${otherBranchMembers} of ${knownMembers} known members in this file belong to another branch. Check that you chose the right branch and file.`
    : "";

  return { rows: results, fileIssues, blockFile };
}
