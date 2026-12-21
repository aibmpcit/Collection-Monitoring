import { hasSnapshot, loanChanges, type LoanChange, type LoanSnapshot } from "../services/loanChanges.js";
import { canShowInline, servedContentType } from "../services/fileTypes.js";
import { Router } from "express";
import { resolveRemarkCategory } from "../services/remarkCategories.js";
import { z } from "zod";
import { query, withTransaction } from "../config/db.js";
import { checkCollections, type UpdatedLoan } from "../services/collectionConflicts.js";
import { toBusinessDateTime } from "../config/time.js";
import { remarkImportOnce } from "../config/env.js";
import { authenticate, authorize, authorizePermission, type AuthedRequest } from "../middleware/auth.js";
import {
  assertBranchAccess,
  canManageRemark,
  formatPaymentId,
  isPaymentStatus,
  paymentAmountError,
  IMPORT_REMARK_CATEGORIES,
  getRequestUser,
  isSuperAdmin,
  nextLoanAccountNo,
  toNumber,
  userBranchId
} from "../services/access.js";
import { getRemarkAttachment, parseAttachment, saveRemarkAttachment } from "../services/remarkAttachments.js";
import { deleteRemarkPhoto, getRemarkPhoto, mapPhotoColumns, parsePhoto, PHOTO_COLUMNS, saveRemarkPhoto } from "../services/remarkPhotos.js";
import { identifierKey, identifierKeySql } from "../services/identifiers.js";
import { mapLoanRow } from "../services/loanRows.js";
import { refreshLoanActionStatus } from "../services/loanActionStatus.js";
import { getPaymentProof, mapProofColumns, mapRemarkLocation, parsePaymentProof, parseRemarkLocation, PROOF_COLUMNS, savePaymentProof, saveRemarkLocation } from "../services/fieldEvidence.js";
import { loanListRouter } from "./loanLists.js";
import type { JwtUser } from "../types/models.js";
import { heldRowFrom, saveUploadIssues, validateUploadRows, type HeldUploadRow } from "../services/loanUploadIssues.js";

const router = Router();
// List endpoints (GET /, /due-soon, /remarked) come before "/:loanId" so their paths match first.
router.use(loanListRouter);

function normalizeImportedWholeNumber(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return 0;
  }

  const raw = String(value).trim().replace(/,/g, "");
  if (!raw) return 0;

  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : Number.NaN;
}

function buildIsoDate(year: number, month: number, day: number): string {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return "";
  }

  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() + 1 !== month ||
    candidate.getUTCDate() !== day
  ) {
    return "";
  }

  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function normalizeImportedDate(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  if (/^\d+(\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (Number.isFinite(serial) && serial > 0) {
      const utcDays = Math.floor(serial - 25569);
      const utcValue = utcDays * 86400 * 1000;
      const parsed = new Date(utcValue);
      if (!Number.isNaN(parsed.getTime())) {
        return buildIsoDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
      }
    }
  }

  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const first = Number(isoMatch[2]);
    const second = Number(isoMatch[3]);
    const month = first > 12 && second <= 12 ? second : first;
    const day = first > 12 && second <= 12 ? first : second;
    return buildIsoDate(year, month, day);
  }

  const slashMatch = raw.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (slashMatch) {
    const first = Number(slashMatch[1]);
    const second = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    const month = first > 12 && second <= 12 ? second : first;
    const day = first > 12 && second <= 12 ? first : second;
    return buildIsoDate(year, month, day);
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return buildIsoDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
  }

  return "";
}

const normalizedDateSchema = z.preprocess(
  (value) => normalizeImportedDate(value),
  z.string().min(1, "Invalid date")
);

const normalizedWholeNumberSchema = z.preprocess(
  (value) => normalizeImportedWholeNumber(value),
  z.number().int().nonnegative()
);

const loanSchema = z.object({
  borrowerId: z.coerce.number().int().positive(),
  loanAccountNo: z.string().trim().optional().default(""),
  loanType: z.string().trim().min(1),
  dateRelease: normalizedDateSchema,
  maturityDate: normalizedDateSchema,
  loanAmount: z.coerce.number().nonnegative(),
  loanBalance: z.coerce.number().nonnegative().default(0),
  principalDue: z.coerce.number().nonnegative(),
  penaltyDue: z.coerce.number().nonnegative(),
  interest: z.coerce.number().nonnegative(),
  otherCharges: z.coerce.number().nonnegative().default(0),
  total: z.coerce.number().nonnegative().default(0),
  parAge: normalizedWholeNumberSchema.default(0),
  status: z.enum(["active", "closed", "overdue"]).default("active"),
  notes: z.string().optional().default("")
});

const loanImportInsertSchema = z.object({
  cifKey: z.string().trim().min(2),
  loanAccountNo: z.string().trim().min(1),
  memberName: z.string().trim().min(2),
  loanType: z.string().trim().min(1),
  dateRelease: normalizedDateSchema,
  maturityDate: normalizedDateSchema,
  loanAmount: z.coerce.number().nonnegative(),
  loanBalance: z.coerce.number().nonnegative().default(0),
  principalDue: z.coerce.number().nonnegative(),
  penaltyDue: z.coerce.number().nonnegative(),
  interest: z.coerce.number().nonnegative(),
  otherCharges: z.coerce.number().nonnegative().default(0),
  total: z.coerce.number().nonnegative().default(0),
  parAge: normalizedWholeNumberSchema.default(0),
  status: z.enum(["active", "closed", "overdue"]).default("active"),
  contactInfo: z.string().trim().default(""),
  address: z.string().trim().min(1).default("NA"),
  notes: z.string().optional().default("")
});

type LoanBulkSkip = {
  row: number;
  loanId: number;
  memberId: number;
  loanAccountNo: string;
  cifKey: string;
  reason: string;
};

type BorrowerImportRecord = {
  id: number;
  branch_id: number | null;
  cif_key: string | null;
  member_name: string | null;
  contact_info: string | null;
  address: string | null;
};

type LoanImportMatchRecord = LoanSnapshot & {
  id: number;
  borrower_id: number;
  branch_id: number | null;
  loan_account_no: string | null;
  cif_key: string | null;
  status?: string;
  /** Balance before this upload; only on loans loaded from the database. */
  loan_balance?: number | string;
};

const IMPORT_FIELD_LABELS: Record<string, string> = {
  cifKey: "Member code", memberName: "Member name", loanAccountNo: "Loan account number", loanType: "Loan product",
  dateRelease: "Release date", maturityDate: "Maturity date", loanAmount: "Loan amount", loanBalance: "Loan balance",
  principalDue: "Principal arrears", penaltyDue: "Fines", interest: "Interest", otherCharges: "Other charges",
  total: "Total", parAge: "PAR age", status: "Status", address: "Address", contactInfo: "Contact no."
};

const IMPORT_SKIP_MESSAGES: Record<string, string> = {
  missing_loan_id_and_member_id_or_cif_key_and_loan_account_no: "Missing member code or loan account number",
  matched_borrower_not_found: "The member for this loan could not be found",
  matched_branch_forbidden: "You can't change loans in another branch",
  borrower_upsert_failed: "The member could not be saved",
  borrower_branch_forbidden: "You can't add members to another branch",
  missing_branch: "No branch chosen for this import",
  duplicate_loan_account_no: "This loan account number is already used by another loan",
  Forbidden: "You can't change records in another branch"
};

/** Turns internal skip codes and validation errors into a sentence for the person importing. */
function readableSkipReason(reason: string): string {
  const validation = reason.match(/^invalid_(?:update|insert)_payload: ([\w.]+): (.*)$/);
  if (validation) {
    const field = IMPORT_FIELD_LABELS[validation[1]] ?? validation[1];
    const detail = validation[2];
    if (/invalid date/i.test(detail)) return `${field} is missing or not a valid date`;
    if (/invalid enum/i.test(detail)) return `${field} is not one of: active, overdue, closed`;
    if (/at least|too_small|String must/i.test(detail)) return `${field} is missing or too short`;
    return `${field}: ${detail}`;
  }
  return IMPORT_SKIP_MESSAGES[reason] ?? reason;
}

const importRemarkSchema = z.object({
  category: z.string().refine(value => IMPORT_REMARK_CATEGORIES.has(value)),
  description: z.string().trim().min(1).max(2000)
});

function summarizeZodError(error: z.ZodError) {
  const firstIssue = error.issues[0];
  if (!firstIssue) {
    return "invalid_payload";
  }

  const path = firstIssue.path.length > 0 ? firstIssue.path.join(".") : "row";
  return `${path}: ${firstIssue.message}`;
}

/**
 * Active / overdue / closed is a label, never typed in by hand: a loan with PAR age above 0 is
 * overdue, otherwise active. "Closed" only comes from leaving the uploaded list (settled), an
 * admin deleting the loan, or a Status column in the import file saying it is paid.
 */
function statusFromParAge(parAge: number): "active" | "overdue" {
  return parAge > 0 ? "overdue" : "active";
}

function normalizeImportedLoanStatus(value: unknown): "active" | "closed" | "overdue" | string {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();

  if (!raw) {
    return "active";
  }

  if (["active", "current", "open"].includes(raw)) {
    return "active";
  }

  if (["closed", "paid", "fully paid", "complete", "completed", "settled"].includes(raw)) {
    return "closed";
  }

  if (["overdue", "past due", "pastdue", "delinquent"].includes(raw)) {
    return "overdue";
  }

  return raw;
}

function normalizedCifKey(value: string) {
  return identifierKey(value);
}

function normalizedLoanAccountKey(value: string) {
  return identifierKey(value);
}

/** Thrown inside the import loop to skip a row with a reason written for the person importing. */
class ImportSkip extends Error {}

function loanIdBorrowerKey(loanId: number, borrowerId: number) {
  return `${loanId}:${borrowerId}`;
}

function loanCifAccountKey(cifKey: string, loanAccountNo: string) {
  return `${normalizedCifKey(cifKey)}::${normalizedLoanAccountKey(loanAccountNo)}`;
}

async function borrowerContext(borrowerId: number) {
  const result = await query<{
    id: number;
    branch_id: number | null;
    cif_key: string | null;
    member_name: string | null;
    contact_info: string | null;
    address: string | null;
  }>(
    `SELECT id, branch_id, cif_key, member_name, contact_info, address
     FROM borrowers
     WHERE id = $1
     LIMIT 1`,
    [borrowerId]
  );
  return result.rows[0] ?? null;
}

async function borrowerContextByCif(cifKey: string) {
  const result = await query<{
    id: number;
    branch_id: number | null;
    cif_key: string | null;
    member_name: string | null;
    contact_info: string | null;
    address: string | null;
  }>(
    `SELECT id, branch_id, cif_key, member_name, contact_info, address
     FROM borrowers
     WHERE cif_key = $1
     LIMIT 1`,
    [cifKey]
  );
  return result.rows[0] ?? null;
}

function borrowerEmail(cifKey: string) {
  return `na+${cifKey.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}@example.com`;
}

async function loanContext(loanId: number) {
  const result = await query<{
    id: number;
    borrower_id: number;
    branch_id: number | null;
    loan_account_no: string | null;
    member_name: string | null;
  }>(
    `SELECT
       l.id,
       l.borrower_id,
       b.branch_id,
       l.loan_account_no,
       b.member_name
     FROM loans l
     INNER JOIN borrowers b ON b.id = l.borrower_id
     WHERE l.id = $1
     LIMIT 1`,
    [loanId]
  );
  return result.rows[0] ?? null;
}


router.post("/", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const parsed = loanSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid loan payload" });
    }

    const borrower = await borrowerContext(parsed.data.borrowerId);
    if (!borrower) {
      return res.status(404).json({ message: "Borrower not found" });
    }
    assertBranchAccess(user, Number(borrower.branch_id ?? 0), "Borrower not found");

    const created = await withTransaction(async (client) => {
      const loanAccountNo = parsed.data.loanAccountNo.trim() || (await nextLoanAccountNo(client));
      const result = await client.query<{ id: number }>(
        `INSERT INTO loans (
           borrower_id, loan_account_no, loan_type, date_release, maturity_date, loan_amount, loan_balance,
           principal_due, penalty_due, interest, other_charges, total, par_age, notes, principal, penalty, due_date, status
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
         ) RETURNING id`,
        [
          parsed.data.borrowerId,
          loanAccountNo,
          parsed.data.loanType.trim(),
          parsed.data.dateRelease.trim(),
          parsed.data.maturityDate.trim(),
          parsed.data.loanAmount,
          parsed.data.loanBalance,
          parsed.data.principalDue,
          parsed.data.penaltyDue,
          parsed.data.interest,
          parsed.data.otherCharges,
          parsed.data.total,
          parsed.data.parAge,
          parsed.data.notes ?? "",
          parsed.data.principalDue,
          parsed.data.penaltyDue,
          parsed.data.maturityDate.trim(),
          statusFromParAge(parsed.data.parAge)
        ]
      );

      return {
        id: result.rows[0].id,
        loanAccountNo
      };
    });

    return res.status(201).json({
      id: created.id,
      borrowerId: parsed.data.borrowerId,
      loanAccountNo: created.loanAccountNo,
      loanType: parsed.data.loanType.trim(),
      dateRelease: parsed.data.dateRelease.trim(),
      maturityDate: parsed.data.maturityDate.trim(),
      loanAmount: parsed.data.loanAmount,
      loanBalance: parsed.data.loanBalance,
      principalDue: parsed.data.principalDue,
      penaltyDue: parsed.data.penaltyDue,
      interest: parsed.data.interest,
      otherCharges: parsed.data.otherCharges,
      total: parsed.data.total,
      parAge: parsed.data.parAge,
      status: statusFromParAge(parsed.data.parAge),
      notes: parsed.data.notes ?? ""
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/bulk", authenticate, authorizePermission("import_collections"), async (req: AuthedRequest, res, next) => {
  try {
    return res.json(await runLoanImport(getRequestUser(req), (req.body ?? {}) as Record<string, unknown>));
  } catch (error) {
    if (error instanceof ImportRequestError) return res.status(400).json({ message: error.message });
    return next(error);
  }
});

/** A problem with the upload as a whole, answered with 400 and this message. */
export class ImportRequestError extends Error {}

export interface LoanImportOptions {
  /** Log the upload in loan_import_runs (off when retrying one held row). */
  recordRun?: boolean;
  /** Store held and skipped rows in the Upload issues tab. */
  recordIssues?: boolean;
}

/**
 * Imports a branch's delinquent / past due list. Every row is checked first (see
 * loanUploadValidation): rows with errors or conflicts are held, not imported, and on a confirmed
 * upload they are stored for the Upload issues tab. When the branch has a master list, members
 * come only from it: the upload never adds a member or changes a member's name.
 */
export async function runLoanImport(user: JwtUser, body: Record<string, unknown>, options: LoanImportOptions = {}) {
    const recordRun = options.recordRun !== false;
    const recordIssues = options.recordIssues !== false;
    const rows = Array.isArray(body.rows) ? body.rows : null;
    if (!rows || rows.length === 0) throw new ImportRequestError("No valid loan rows found in file");
    const allRows = rows as Array<Record<string, unknown>>;
    // One file per branch: the whole upload belongs to the chosen branch.
    const importBranchId = isSuperAdmin(user) ? Number(body.branchId ?? 0) : userBranchId(user);
    if (!Number.isInteger(importBranchId) || importBranchId <= 0) throw new ImportRequestError("Choose the branch this file belongs to");
    const preview = body.preview === true;
    // Loans missing from the branch's updated list move to Settled Accounts unless the uploader
    // explicitly opts out (e.g. a partial test file).
    const closeMissing = body.closeMissing !== false;
    const fileName = String(body.fileName ?? "").trim().slice(0, 255);
    const rowsInFile = Math.max(allRows.length, Number(body.rowsInFile ?? 0) || 0);
    // The report's "Date As Of": payments collected after it are compared with next week's upload.
    const asOf = typeof body.asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.asOf) ? body.asOf : null;

    // Check every row against the master list and the stored records before touching anything.
    const allBranches = await query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM branches");
    // Only super admins see other branches by name; managers and LAS just learn it is "another branch".
    const labelFor = (branchId: number | null | undefined) => {
      if (!isSuperAdmin(user) && Number(branchId ?? 0) !== importBranchId) return "another branch";
      const branch = allBranches.rows.find(item => Number(item.id) === Number(branchId ?? 0));
      return branch ? `${branch.code} - ${branch.name}` : "another branch";
    };
    // A branch's first upload (no loans yet) is its master list: it adds the members it names and
    // marks them as the branch's list. Later weekly uploads only update loans.
    const branchLoans = await query<{ id: number }>(
      "SELECT l.id FROM loans l INNER JOIN borrowers b ON b.id = l.borrower_id WHERE b.branch_id = $1 LIMIT 1", [importBranchId]);
    const firstUpload = branchLoans.rows.length === 0;
    let membersAdded = 0;
    const validation = await validateUploadRows(allRows, importBranchId, labelFor, undefined, firstUpload);
    if (validation.blockFile) throw new ImportRequestError(validation.blockFile);

    // On a check: if most of the file's loan accounts are already recorded under another branch,
    // say which one, so a file picked for the wrong branch is caught before anything is saved.
    // Super admins only: they pick the branch, and other roles must not learn another branch's records.
    let branchGuess: { branchId: number; label: string; name: string; matches: number; accounts: number } | null = null;
    const fileAccountList = Array.from(new Set(allRows.map(row => identifierKey(String(row?.loanAccountNo ?? ""))).filter(Boolean)));
    if (preview && isSuperAdmin(user) && importBranchId > 0 && fileAccountList.length > 0) {
      const perBranch = new Map<number, number>();
      for (let start = 0; start < fileAccountList.length; start += 500) {
        const chunk = fileAccountList.slice(start, start + 500);
        const found = await query<{ branch_id: number | null; matches: number }>(
          `SELECT b.branch_id, COUNT(DISTINCT ${identifierKeySql("l.loan_account_no")}) AS matches
           FROM loans l JOIN borrowers b ON b.id = l.borrower_id
           WHERE ${identifierKeySql("l.loan_account_no")} IN (${chunk.map((_, index) => `$${index + 1}`).join(", ")})
           GROUP BY b.branch_id`, chunk);
        for (const row of found.rows) {
          if (row.branch_id) perBranch.set(Number(row.branch_id), (perBranch.get(Number(row.branch_id)) ?? 0) + Number(row.matches));
        }
      }
      const [top] = [...perBranch.entries()].sort((a, b) => b[1] - a[1]);
      if (top && top[0] !== importBranchId && top[1] >= fileAccountList.length / 2) {
        const branch = allBranches.rows.find(item => Number(item.id) === top[0]);
        branchGuess = { branchId: top[0], label: labelFor(top[0]), name: branch?.name ?? labelFor(top[0]), matches: top[1], accounts: fileAccountList.length };
      }
    }
    const heldRows: HeldUploadRow[] = [];
    const importRows: Array<Record<string, unknown>> = [];
    for (const result of validation.rows) {
      const data = allRows[result.index];
      const held = heldRowFrom(result, data);
      if (held) heldRows.push(held);
      // The master list's spelling of the name is the one kept.
      else importRows.push(result.masterName ? { ...data, memberName: result.masterName } : data);
    }
    const skippedHeld: HeldUploadRow[] = [];
    // Updated loans, to compare with the payments collected since the last upload.
    const updatedLoans: UpdatedLoan[] = [];
    let collectionIssues: HeldUploadRow[] = [];

    let inserted = 0;
    let updated = 0;
    // Of the updated loans, how many had a figure that differs from what was stored.
    let changed = 0;
    const changedLoans: Array<{ loanAccountNo: string; memberName: string; changes: LoanChange[] }> = [];
    let reopened = 0;
    let closed = 0;
    let notInFile = 0;
    let remarksDuplicate = 0;
    let openBefore = 0;
    let skipped = 0;
    let remarksImported = 0;
    let remarksInFile = 0;
    let remarksNote = "";
    const closedLoans: Array<{ loanAccountNo: string; memberName: string }> = [];
    const skippedRows: LoanBulkSkip[] = [];
    // Thrown to roll back a preview after every count has been worked out.
    const previewDone = new Error("preview");
    const explicitLoanIds = Array.from(
      new Set(
        importRows.map((row) => Number(row?.loanId ?? 0)).filter((loanId) => Number.isInteger(loanId) && loanId > 0)
      )
    );
    const importedBorrowerIds = Array.from(
      new Set(
        importRows
          .map((row) => Number(row?.memberId ?? row?.borrowerId ?? 0))
          .filter((borrowerId) => Number.isInteger(borrowerId) && borrowerId > 0)
      )
    );
    const importedCifKeys = Array.from(
      new Set(
        importRows
          .map((row) => String(row?.cifKey ?? "").trim())
          .filter((cifKey) => cifKey.length > 0)
      )
    );
    const importedLoanAccountNos = Array.from(
      new Set(
        importRows
          .map((row) => String(row?.loanAccountNo ?? "").trim())
          .filter((loanAccountNo) => loanAccountNo.length > 0)
      )
    );

    try {
    await withTransaction(async (client) => {
      const branchLabels = new Map<number, string>();
      const branchRows = await client.query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM branches");
      branchRows.rows.forEach(branch => branchLabels.set(Number(branch.id), `${branch.code} - ${branch.name}`));
      const branchLabel = (branchId: number | null | undefined) => branchLabels.get(Number(branchId ?? 0)) ?? "another branch";
      // Records already in a branch stay there; a file for a different branch must not claim them.
      const assertSameBranch = (existingBranchId: number | null | undefined, importBranchId: number, what: string) => {
        if (existingBranchId && importBranchId > 0 && Number(existingBranchId) !== importBranchId) {
          throw new ImportSkip(`${what} belongs to ${branchLabel(existingBranchId)}; import it under that branch`);
        }
      };

      // With REMARK_IMPORT_ONCE, remarks come in only on a branch's first import, by a super admin.
      // Otherwise (testing) every import brings them in, skipping ones already stored.
      const importOnce = remarkImportOnce();
      const remarkLock = importOnce
        ? await client.query<{ imported_at: string; username: string | null }>(
          `SELECT r.imported_at, COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS username FROM branch_remark_imports r LEFT JOIN users u ON u.id = r.imported_by
           WHERE r.branch_id = $1 LIMIT 1`,
          [importBranchId]
        )
        : { rows: [] as Array<{ imported_at: string; username: string | null }> };
      const lockedAt = remarkLock.rows[0];
      const remarksAllowed = importOnce ? isSuperAdmin(user) && !lockedAt : true;
      const touchedLoanIds = new Set<number>();
      const closedLoanIds: number[] = [];
      // Held rows count as "in the file" too, so their loans are never closed.
      const fileAccountKeys = new Set(allRows.map((row) => identifierKey(String(row?.loanAccountNo ?? ""))).filter(Boolean));
      const openBeforeResult = await client.query<{ total: number }>(
        `SELECT COUNT(*) AS total FROM loans l JOIN borrowers b ON b.id = l.borrower_id WHERE b.branch_id = $1 AND l.status != 'closed'`,
        [importBranchId]
      );
      openBefore = Number(openBeforeResult.rows[0]?.total ?? 0);

      const importRemarksFor = async (loanId: number, row: Record<string, unknown>) => {
        const remarks = Array.isArray(row?.remarks) ? row.remarks : [];
        if (!remarks.length) return;
        // Re-importing the same file must not duplicate remarks the loan already has.
        const stored = remarksAllowed && !importOnce
          ? await client.query<{ remark_category: string; remark_text: string }>(
            "SELECT remark_category, remark_text FROM loan_remarks WHERE loan_id = $1", [loanId])
          : { rows: [] as Array<{ remark_category: string; remark_text: string }> };
        const storedKeys = new Set(stored.rows.map(item => `${item.remark_category}\u0000${String(item.remark_text).trim()}`));
        for (const candidate of remarks) {
          const remark = importRemarkSchema.safeParse(candidate);
          if (!remark.success) continue;
          remarksInFile += 1;
          if (!remarksAllowed) continue;
          const key = `${remark.data.category}\u0000${remark.data.description}`;
          if (storedKeys.has(key)) { remarksDuplicate += 1; continue; }
          storedKeys.add(key);
          await client.query(
            "INSERT INTO loan_remarks (loan_id, remark_text, remark_category, created_by) VALUES ($1, $2, $3, $4)",
            [loanId, remark.data.description, remark.data.category, user.id]
          );
          remarksImported += 1;
        }
      };

      const borrowersById = new Map<number, BorrowerImportRecord>();
      const borrowersByCif = new Map<string, BorrowerImportRecord>();
      const loansById = new Map<number, LoanImportMatchRecord>();
      const loansByIdBorrower = new Map<string, LoanImportMatchRecord>();
      const loansByCifAccount = new Map<string, LoanImportMatchRecord>();
      const loansByAccountNo = new Map<string, LoanImportMatchRecord>();
      const loanIdsByBorrowerId = new Map<number, Set<number>>();

      const rememberLoanForBorrower = (borrowerId: number, loanId: number) => {
        const relatedLoanIds = loanIdsByBorrowerId.get(borrowerId) ?? new Set<number>();
        relatedLoanIds.add(loanId);
        loanIdsByBorrowerId.set(borrowerId, relatedLoanIds);
      };

      const forgetLoanForBorrower = (borrowerId: number, loanId: number) => {
        const relatedLoanIds = loanIdsByBorrowerId.get(borrowerId);
        if (!relatedLoanIds) return;
        relatedLoanIds.delete(loanId);
        if (relatedLoanIds.size === 0) {
          loanIdsByBorrowerId.delete(borrowerId);
        }
      };

      const syncCachedLoansForBorrower = (borrower: BorrowerImportRecord) => {
        const relatedLoanIds = Array.from(loanIdsByBorrowerId.get(borrower.id) ?? []);
        for (const loanId of relatedLoanIds) {
          const loan = loansById.get(loanId);
          if (!loan) continue;
          cacheLoan({
            ...loan,
            branch_id: borrower.branch_id,
            cif_key: borrower.cif_key
          });
        }
      };

      const cacheBorrower = (borrower: BorrowerImportRecord) => {
        const previous = borrowersById.get(borrower.id);
        if (previous?.cif_key && previous.cif_key !== borrower.cif_key) {
          borrowersByCif.delete(normalizedCifKey(previous.cif_key));
        }

        borrowersById.set(borrower.id, borrower);
        if (borrower.cif_key) {
          borrowersByCif.set(normalizedCifKey(borrower.cif_key), borrower);
        }
      };

      const cacheLoan = (loan: LoanImportMatchRecord) => {
        const previous = loansById.get(loan.id);
        if (previous) {
          loansByIdBorrower.delete(loanIdBorrowerKey(previous.id, previous.borrower_id));
          if (previous.cif_key && previous.loan_account_no) {
            loansByCifAccount.delete(loanCifAccountKey(previous.cif_key, previous.loan_account_no));
          }
          if (previous.loan_account_no) {
            loansByAccountNo.delete(normalizedLoanAccountKey(previous.loan_account_no));
          }
          forgetLoanForBorrower(previous.borrower_id, previous.id);
        }

        loansById.set(loan.id, loan);
        loansByIdBorrower.set(loanIdBorrowerKey(loan.id, loan.borrower_id), loan);
        rememberLoanForBorrower(loan.borrower_id, loan.id);
        if (loan.cif_key && loan.loan_account_no) {
          loansByCifAccount.set(loanCifAccountKey(loan.cif_key, loan.loan_account_no), loan);
        }
        if (loan.loan_account_no) {
          loansByAccountNo.set(normalizedLoanAccountKey(loan.loan_account_no), loan);
        }
      };

      const upsertBorrower = async (params: {
        borrowerId?: number;
        cifKey: string;
        memberName: string;
        contactInfo: string;
        address: string;
        branchId: number;
      }) => {
        let borrower =
          (params.borrowerId && params.borrowerId > 0 ? borrowersById.get(params.borrowerId) : null) ??
          borrowersByCif.get(normalizedCifKey(params.cifKey)) ??
          null;

        if (borrower) {
          assertSameBranch(borrower.branch_id, params.branchId, `Member ${borrower.cif_key ?? params.cifKey}`);
          assertBranchAccess(user, Number(borrower.branch_id ?? params.branchId));
          const nextBranchId = borrower.branch_id ?? params.branchId;
          // A blank cell means "not provided", so keep what is already stored.
          const contactInfo = params.contactInfo || borrower.contact_info || "";
          const address = params.address || borrower.address || "NA";
          const isUnchanged =
            (borrower.cif_key ?? "") === params.cifKey &&
            Number(nextBranchId ?? 0) === Number(borrower.branch_id ?? 0) &&
            (borrower.member_name ?? "") === params.memberName &&
            (borrower.contact_info ?? "") === contactInfo &&
            (borrower.address ?? "") === address;

          // The first upload still marks an unchanged member as part of the branch's list.
          if (isUnchanged && !firstUpload) {
            return borrower;
          }

          const result = await client.query<BorrowerImportRecord>(
            `UPDATE borrowers
             SET cif_key = $1,
                 branch_id = $2,
                 member_name = $3,
                 contact_info = $4,
                 address = $5,
                 name = $6,
                 phone = $7,
                 email = $8,
                 master_listed_at = ${firstUpload ? "NOW()" : "master_listed_at"}
             WHERE id = $9
             RETURNING id, branch_id, cif_key, member_name, contact_info, address`,
            [
              params.cifKey,
              nextBranchId,
              params.memberName,
              contactInfo,
              address,
              params.memberName,
              contactInfo,
              borrowerEmail(params.cifKey),
              borrower.id
            ]
          );

          borrower = result.rowCount > 0 ? {
            id: borrower.id,
            branch_id: nextBranchId,
            cif_key: params.cifKey,
            member_name: params.memberName,
            contact_info: contactInfo,
            address
          } : null;
          if (borrower) {
            cacheBorrower(borrower);
            syncCachedLoansForBorrower(borrower);
          }
          return borrower;
        }

        // Only the branch's first upload adds members; validation holds unknown codes on later ones.
        if (!firstUpload) return null;
        const insertedBorrower = await client.query<BorrowerImportRecord>(
          `INSERT INTO borrowers (cif_key, branch_id, member_name, contact_info, address, name, phone, email, master_listed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
           RETURNING id, branch_id, cif_key, member_name, contact_info, address`,
          [params.cifKey, params.branchId, params.memberName, params.contactInfo, params.address || "NA", params.memberName, params.contactInfo, borrowerEmail(params.cifKey)]
        );
        borrower = insertedBorrower.rows[0] ? {
          id: insertedBorrower.rows[0].id, branch_id: params.branchId, cif_key: params.cifKey,
          member_name: params.memberName, contact_info: params.contactInfo, address: params.address || "NA"
        } : null;
        if (borrower) {
          membersAdded += 1;
          cacheBorrower(borrower);
          syncCachedLoansForBorrower(borrower);
        }
        return borrower;
      };

      if (importedBorrowerIds.length > 0 || importedCifKeys.length > 0) {
        const borrowerResult = await client.query<BorrowerImportRecord>(
          `SELECT id, branch_id, cif_key, member_name, contact_info, address
           FROM borrowers
           WHERE id IN ($1) OR ${identifierKeySql("cif_key")} IN ($2)`,
          [importedBorrowerIds, importedCifKeys.map(identifierKey)]
        );
        borrowerResult.rows.forEach(cacheBorrower);
      }

      if (explicitLoanIds.length > 0 || importedLoanAccountNos.length > 0) {
        const loanResult = await client.query<LoanImportMatchRecord>(
          `SELECT l.id, l.borrower_id, b.branch_id, l.loan_account_no, b.cif_key, l.status, l.loan_balance,
                  l.loan_type, DATE_FORMAT(l.date_release, '%Y-%m-%d') AS date_release, DATE_FORMAT(l.maturity_date, '%Y-%m-%d') AS maturity_date,
                  l.loan_amount, l.principal_due, l.penalty_due, l.interest, l.other_charges, l.total, l.par_age
           FROM loans l
           INNER JOIN borrowers b ON b.id = l.borrower_id
           WHERE l.id IN ($1) OR ${identifierKeySql("l.loan_account_no")} IN ($2)`,
          [explicitLoanIds, importedLoanAccountNos.map(identifierKey)]
        );
        loanResult.rows.forEach(cacheLoan);

        const missingBorrowerIds = Array.from(
          new Set(
            loanResult.rows
              .map((row) => row.borrower_id)
              .filter((borrowerId) => borrowerId > 0 && !borrowersById.has(borrowerId))
          )
        );

        if (missingBorrowerIds.length > 0) {
          const relatedBorrowers = await client.query<BorrowerImportRecord>(
            `SELECT id, branch_id, cif_key, member_name, contact_info, address
             FROM borrowers
             WHERE id = ANY($1::int[])`,
            [missingBorrowerIds]
          );
          relatedBorrowers.rows.forEach(cacheBorrower);
        }
      }

      for (const [index, row] of importRows.entries()) {
        // The spreadsheet row the browser read this from; falls back to position for older clients.
        const rowNumber = Number(row?.row ?? 0) > 0 ? Number(row.row) : index + 2;
        const explicitLoanId = Number(row?.loanId ?? 0);
        const borrowerId = Number(row?.memberId ?? row?.borrowerId ?? 0);
        const cifKey = String(row?.cifKey ?? "").trim();
        const loanAccountNo = String(row?.loanAccountNo ?? "").trim();
        const memberName = String(row?.memberName ?? "").trim();
        const contactInfo = String(row?.contactInfo ?? "").trim();
        const address = String(row?.address ?? "").trim();
        const importedParAge = Number(row?.parAge ?? 0);
        const normalizedStatus = String(row?.status ?? "").trim()
          ? normalizeImportedLoanStatus(row?.status)
          : importedParAge > 0 ? "overdue" : "active";
        const resolvedBranchId = importBranchId;
        const hasLoanAndBorrowerIds = explicitLoanId > 0 && borrowerId > 0;
        const hasCifAndAccountNo = Boolean(cifKey && loanAccountNo);
        const pushSkip = (reason: string) => {
          skipped += 1;
          const readable = readableSkipReason(reason);
          skippedRows.push({
            row: rowNumber,
            loanId: explicitLoanId,
            memberId: borrowerId,
            loanAccountNo,
            cifKey,
            reason: readable
          });
          skippedHeld.push({
            row: rowNumber, loanAccountNo, cifKey, memberName, masterName: "", level: "error",
            issues: [{ code: "NOT_SAVED", level: "error", message: readable }], data: row
          });
        };

        try {
          if (!hasLoanAndBorrowerIds && !hasCifAndAccountNo) {
            pushSkip("missing_loan_id_and_member_id_or_cif_key_and_loan_account_no");
            continue;
          }

          let matchedLoan = hasLoanAndBorrowerIds ? loansByIdBorrower.get(loanIdBorrowerKey(explicitLoanId, borrowerId)) ?? null : null;
          if (!matchedLoan && hasCifAndAccountNo) {
            matchedLoan = loansByCifAccount.get(loanCifAccountKey(cifKey, loanAccountNo)) ?? null;
          }

          if (matchedLoan) {
            let borrower = borrowersById.get(matchedLoan.borrower_id) ?? null;
            if (!borrower) {
              pushSkip("matched_borrower_not_found");
              continue;
            }

            assertSameBranch(matchedLoan.branch_id ?? borrower.branch_id, resolvedBranchId, `Loan ${matchedLoan.loan_account_no ?? loanAccountNo}`);
            try {
              assertBranchAccess(user, Number(matchedLoan.branch_id ?? borrower.branch_id ?? 0));
            } catch {
              pushSkip("matched_branch_forbidden");
              continue;
            }

            if (cifKey && memberName) {
              const branchId = Number(borrower.branch_id ?? resolvedBranchId ?? 0);
              if (branchId > 0) {
                const updatedBorrower = await upsertBorrower({
                  borrowerId: borrower.id,
                  cifKey,
                  memberName,
                  contactInfo,
                  address,
                  branchId
                });
                if (!updatedBorrower) {
                  pushSkip("borrower_upsert_failed");
                  continue;
                }
                borrower = updatedBorrower;
              }
            }

            const parsed = loanSchema.safeParse({
              borrowerId: borrower.id,
              loanAccountNo,
              loanType: String(row?.loanType ?? "").trim(),
              dateRelease: String(row?.dateRelease ?? "").trim(),
              maturityDate: String(row?.maturityDate ?? "").trim(),
              loanAmount: Number(row?.loanAmount ?? 0),
              loanBalance: Number(row?.loanBalance ?? 0),
              principalDue: Number(row?.principalDue ?? 0),
              penaltyDue: Number(row?.penaltyDue ?? 0),
              interest: Number(row?.interest ?? 0),
              otherCharges: Number(row?.otherCharges ?? 0),
              total: Number(row?.total ?? 0),
              parAge: Number(row?.parAge ?? 0),
              status: normalizedStatus,
              notes: ""
            });

            if (!parsed.success) {
              pushSkip(`invalid_update_payload: ${summarizeZodError(parsed.error)}`);
              continue;
            }

            const duplicateLoan = loansByAccountNo.get(normalizedLoanAccountKey(loanAccountNo));
            if (duplicateLoan && duplicateLoan.id !== matchedLoan.id) {
              pushSkip("duplicate_loan_account_no");
              continue;
            }

            await client.query(
              `UPDATE loans
               SET borrower_id = $1, loan_account_no = $2, loan_type = $3, date_release = $4, maturity_date = $5, loan_amount = $6,
                   loan_balance = $7, principal_due = $8, penalty_due = $9, interest = $10, other_charges = $11, total = $12,
                   par_age = $13, notes = COALESCE($14, notes), principal = $15, penalty = $16, due_date = $17, status = $18, created_at = CURRENT_TIMESTAMP,
                   closed_reason = IF($18 = 'closed', closed_reason, NULL), closed_at = IF($18 = 'closed', closed_at, NULL)
               WHERE id = $19`,
              [
                borrower.id,
                loanAccountNo,
                parsed.data.loanType.trim(),
                parsed.data.dateRelease.trim(),
                parsed.data.maturityDate.trim(),
                parsed.data.loanAmount,
                parsed.data.loanBalance,
                parsed.data.principalDue,
                parsed.data.penaltyDue,
                parsed.data.interest,
                parsed.data.otherCharges,
                parsed.data.total,
                parsed.data.parAge,
                null,
                parsed.data.principalDue,
                parsed.data.penaltyDue,
                parsed.data.maturityDate.trim(),
                parsed.data.status,
                matchedLoan.id
              ]
            );


            if (matchedLoan.status === "closed" && parsed.data.status !== "closed") reopened += 1;
            // A loan listed twice in the file has no stored snapshot the second time; count it as changed.
            const changes = hasSnapshot(matchedLoan) ? loanChanges(matchedLoan, parsed.data) : [{ field: "Listed again in this file", before: "", after: "" }];
            if (changes.length > 0) {
              changed += 1;
              changedLoans.push({ loanAccountNo, memberName: memberName || borrower.member_name || "", changes });
            }
            if (matchedLoan.loan_balance !== undefined) {
              updatedLoans.push({
                loanId: matchedLoan.id, oldBalance: Number(matchedLoan.loan_balance) || 0, newBalance: parsed.data.loanBalance,
                row: rowNumber, loanAccountNo, cifKey, memberName, data: row
              });
            }
            matchedLoan = {
              id: matchedLoan.id,
              borrower_id: borrower.id,
              branch_id: borrower.branch_id,
              loan_account_no: loanAccountNo,
              cif_key: borrower.cif_key ?? cifKey,
              status: parsed.data.status
            };
            cacheLoan(matchedLoan);
            touchedLoanIds.add(matchedLoan.id);
            await importRemarksFor(matchedLoan.id, row);
            updated += 1;
            continue;
          }

          const insertPayload = loanImportInsertSchema.safeParse({
            cifKey,
            loanAccountNo,
            memberName,
            loanType: String(row?.loanType ?? "").trim(),
            dateRelease: String(row?.dateRelease ?? "").trim(),
            maturityDate: String(row?.maturityDate ?? "").trim(),
            loanAmount: Number(row?.loanAmount ?? 0),
            loanBalance: Number(row?.loanBalance ?? 0),
            principalDue: Number(row?.principalDue ?? 0),
            penaltyDue: Number(row?.penaltyDue ?? 0),
            interest: Number(row?.interest ?? 0),
            otherCharges: Number(row?.otherCharges ?? 0),
            total: Number(row?.total ?? 0),
            parAge: Number(row?.parAge ?? 0),
            status: normalizedStatus,
            contactInfo,
            address: address || "NA",
            notes: ""
          });

          if (!insertPayload.success) {
            pushSkip(`invalid_insert_payload: ${summarizeZodError(insertPayload.error)}`);
            continue;
          }

          if (resolvedBranchId <= 0) {
            pushSkip("missing_branch");
            continue;
          }

          const borrower = await upsertBorrower({
            borrowerId: borrowerId > 0 ? borrowerId : undefined,
            cifKey: insertPayload.data.cifKey,
            memberName: insertPayload.data.memberName,
            contactInfo: insertPayload.data.contactInfo,
            address,
            branchId: resolvedBranchId
          });

          if (!borrower) {
            pushSkip("borrower_upsert_failed");
            continue;
          }

          try {
            assertBranchAccess(user, Number(borrower.branch_id ?? resolvedBranchId));
          } catch {
            pushSkip("borrower_branch_forbidden");
            continue;
          }

          const duplicateLoan = loansByAccountNo.get(normalizedLoanAccountKey(insertPayload.data.loanAccountNo));
          if (duplicateLoan) {
            const owner = borrowersById.get(duplicateLoan.borrower_id);
            pushSkip(owner?.cif_key && identifierKey(owner.cif_key) !== identifierKey(cifKey)
              ? `Loan ${duplicateLoan.loan_account_no} already belongs to member ${owner.cif_key}`
              : "duplicate_loan_account_no");
            continue;
          }

          const insertedLoan = await client.query<{ id: number }>(
            `INSERT INTO loans (
               borrower_id, loan_account_no, loan_type, date_release, maturity_date, loan_amount, loan_balance,
               principal_due, penalty_due, interest, other_charges, total, par_age, notes, principal, penalty, due_date, status
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
             )
             RETURNING id`,
            [
              borrower.id,
              insertPayload.data.loanAccountNo,
              insertPayload.data.loanType,
              insertPayload.data.dateRelease,
              insertPayload.data.maturityDate,
              insertPayload.data.loanAmount,
              insertPayload.data.loanBalance,
              insertPayload.data.principalDue,
              insertPayload.data.penaltyDue,
              insertPayload.data.interest,
              insertPayload.data.otherCharges,
              insertPayload.data.total,
              insertPayload.data.parAge,
              insertPayload.data.notes ?? "",
              insertPayload.data.principalDue,
              insertPayload.data.penaltyDue,
              insertPayload.data.maturityDate,
              insertPayload.data.status
            ]
          );


          cacheLoan({
            id: insertedLoan.rows[0].id,
            borrower_id: borrower.id,
            branch_id: borrower.branch_id,
            loan_account_no: insertPayload.data.loanAccountNo,
            cif_key: borrower.cif_key ?? insertPayload.data.cifKey,
            status: insertPayload.data.status
          });
          touchedLoanIds.add(insertedLoan.rows[0].id);
          await importRemarksFor(insertedLoan.rows[0].id, row);
          inserted += 1;
        } catch (error) {
          pushSkip(error instanceof Error ? error.message : "unexpected_error");
        }
      }

      // The file is the branch's complete overdue list: open loans missing from it were paid or
      // settled. They are listed always and closed (history kept) only when the uploader asks.
      // Loans present in the file are never closed, even if their row was skipped, and nothing
      // closes when no row could be saved.
      if (inserted + updated > 0) {
        const stillOpen = await client.query<{ id: number; loan_account_no: string | null; member_name: string | null }>(
          `SELECT l.id, l.loan_account_no, COALESCE(b.member_name, b.name) AS member_name
           FROM loans l JOIN borrowers b ON b.id = l.borrower_id
           WHERE b.branch_id = $1 AND l.status != 'closed'`,
          [importBranchId]
        );
        const missing = stillOpen.rows.filter((loan) => !touchedLoanIds.has(Number(loan.id)) && !fileAccountKeys.has(identifierKey(loan.loan_account_no)));
        if (closeMissing && missing.length) {
          await client.query(
            "UPDATE loans SET status = 'closed', closed_reason = 'not_in_import', closed_at = NOW() WHERE id IN ($1)",
            [missing.map((loan) => Number(loan.id))]
          );
        }
        notInFile = missing.length;
        closed = closeMissing ? missing.length : 0;
        if (closeMissing) closedLoanIds.push(...missing.map((loan) => Number(loan.id)));
        closedLoans.push(...missing.map((loan) => ({ loanAccountNo: loan.loan_account_no ?? "", memberName: loan.member_name ?? "" })));
      }

      if (remarksInFile > 0 && !remarksAllowed) {
        remarksNote = lockedAt
          ? `Actions taken for this branch were already imported on ${String(lockedAt.imported_at).slice(0, 10)}${lockedAt.username ? ` by ${lockedAt.username}` : ""}; action taken columns were ignored.`
          : "Only a super admin can import actions taken, on a branch's first import; action taken columns were ignored.";
      }
      if (remarksDuplicate > 0) {
        remarksNote = `${remarksDuplicate} action(s) taken were already in the system and were skipped.`;
      }
      if (importOnce && remarksImported > 0) {
        await client.query(
          "INSERT INTO branch_remark_imports (branch_id, imported_by, remarks_imported) VALUES ($1, $2, $3)",
          [importBranchId, user.id, remarksImported]
        );
      }

      // Collection conflicts: whole uploads only, not a retried row.
      if (recordRun) {
        collectionIssues = await checkCollections(client, { updated: updatedLoans, closedLoanIds, asOf, preview });
      }

      if (preview) throw previewDone;
      let runId: number | null = null;
      if (recordRun) {
        const run = await client.query<{ id: number }>(
          `INSERT INTO loan_import_runs (branch_id, uploaded_by, file_name, rows_in_file, inserted, updated, changed, reopened, closed, skipped, remarks_imported)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [importBranchId, user.id, fileName || null, rowsInFile, inserted, updated, changed, reopened, closed, skipped + heldRows.length, remarksImported]
        );
        runId = Number(run.rows[0]?.id ?? 0) || null;
      }
      if (recordIssues) {
        await saveUploadIssues(client, {
          branchId: importBranchId, runId, fileName, userId: user.id,
          rows: [...heldRows, ...skippedHeld, ...collectionIssues].sort((a, b) => a.row - b.row), supersede: recordRun
        });
      }
    });
    } catch (error) {
      if (error !== previewDone) throw error;
    }

    const withIssues = validation.rows.filter(row => row.issues.length > 0);
    return {
      preview, closeMissing, inserted, updated, changed, unchanged: updated - changed, changedLoans, reopened, closed, notInFile, openBefore, skipped, skippedRows,
      closedLoans: closedLoans.slice(0, 200), remarksImported, remarksDuplicate, remarksInFile, remarksNote,
      held: heldRows.length,
      branchGuess,
      firstUpload, membersAdded,
      collectionConflicts: collectionIssues.length,
      validation: {
        masterListActive: !validation.fileIssues.some(issue => issue.code === "NO_MASTER_LIST"),
        ready: importRows.length,
        errors: heldRows.filter(row => row.level === "error").length,
        conflicts: heldRows.filter(row => row.level === "conflict").length,
        warnings: withIssues.filter(row => row.level === "warning").length,
        fileIssues: validation.fileIssues,
        rows: withIssues.slice(0, 5000).map(({ index: _index, ...row }) => row)
      }
    };
}

router.delete("/remarks/bulk", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const parsed = z.object({ ids: z.array(z.number().int().positive()).min(1).max(10000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Valid action taken ids are required" });
    const user = getRequestUser(req);
    const deleted = await withTransaction(async client => {
      let count = 0;
      const affectedLoans = new Set<number>();
      for (const id of new Set(parsed.data.ids)) {
        const existing = await client.query<{ branch_id: number; loan_id: number }>(
          "SELECT b.branch_id, r.loan_id FROM loan_remarks r JOIN loans l ON l.id = r.loan_id JOIN borrowers b ON b.id = l.borrower_id WHERE r.id = $1 FOR UPDATE", [id]
        );
        if (!existing.rows[0]) continue;
        // Another branch's action is skipped exactly like an id that doesn't exist.
        try { assertBranchAccess(user, Number(existing.rows[0].branch_id)); } catch { continue; }
        await client.query("DELETE FROM remark_attachments WHERE remark_kind = 'loan' AND remark_id = $1", [id]);
        await deleteRemarkPhoto(client, "loan", id);
        await client.query("DELETE FROM loan_remarks WHERE id = $1", [id]);
        affectedLoans.add(Number(existing.rows[0].loan_id));
        count += 1;
      }
      return count;
    });
    return res.json({ deleted });
  } catch (error) {
    return next(error);
  }
});

router.delete("/bulk", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map((id: unknown) => Number(id)).filter((id: number) => Number.isInteger(id) && id > 0)
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ message: "No loan ids provided" });
    }

    let deleted = 0;
    const skipped: Array<{ id: number; reason: string }> = [];

    for (const loanId of ids) {
      const context = await loanContext(loanId);
      if (!context) {
        skipped.push({ id: loanId, reason: "not_found" });
        continue;
      }
      try {
        assertBranchAccess(user, Number(context.branch_id ?? 0));
      } catch {
        skipped.push({ id: loanId, reason: "not_found" }); // another branch's record counts as missing
        continue;
      }

      try {
        await query("UPDATE loans SET status = 'closed', closed_reason = 'deleted', closed_at = NOW() WHERE id = $1", [loanId]);
        deleted += 1;
      } catch {
        skipped.push({ id: loanId, reason: "delete_failed" });
      }
    }

    return res.json({ deleted, skipped });
  } catch (error) {
    return next(error);
  }
});

router.get("/:loanId", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    if (!Number.isInteger(loanId) || loanId <= 0) {
      return res.status(400).json({ message: "Invalid loan id" });
    }

    const result = await query(
      `SELECT
         l.id,
         l.borrower_id,
         l.loan_account_no,
         l.loan_type,
         l.date_release,
         l.maturity_date,
         l.loan_amount,
         l.loan_balance,
         l.principal_due,
         l.penalty_due,
         l.other_charges,
         l.total,
         l.par_age,
         l.notes,
         l.principal,
         l.interest,
         l.penalty,
         l.due_date,
         l.status,
         l.action_status,
         l.action_status_at,
         COALESCE(NULLIF(TRIM(asu.full_name), ''), asu.username) AS action_status_by_name,
         DATE_FORMAT(l.created_at, '%Y-%m-%dT%H:%i:%s') AS imported_at,
         b.branch_id,
         b.cif_key,
         b.member_name,
         b.contact_info,
         b.address
       FROM loans l
       INNER JOIN borrowers b ON b.id = l.borrower_id
       LEFT JOIN users asu ON asu.id = l.action_status_by
       WHERE l.id = $1
       LIMIT 1`,
      [loanId]
    );

    const row = result.rows[0];
    if (!row) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(row.branch_id ?? 0), "Loan not found");

    return res.json({
      ...mapLoanRow(row),
      cifKey: String(row.cif_key ?? ""),
      memberName: String(row.member_name ?? ""),
      contactInfo: String(row.contact_info ?? ""),
      address: String(row.address ?? "")
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:loanId", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    if (!Number.isInteger(loanId) || loanId <= 0) {
      return res.status(400).json({ message: "Invalid loan id" });
    }

    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    const parsed = loanSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid loan payload" });
    }
    const current = await query<{ status: string }>("SELECT status FROM loans WHERE id = $1 LIMIT 1", [loanId]);
    const status = current.rows[0]?.status === "closed" ? "closed" : statusFromParAge(parsed.data.parAge);

    await query(
      `UPDATE loans
       SET loan_account_no = $1, loan_type = $2, date_release = $3, maturity_date = $4, loan_amount = $5, loan_balance = $6,
           principal_due = $7, penalty_due = $8, interest = $9, other_charges = $10, total = $11, par_age = $12,
           notes = $13, principal = $14, penalty = $15, due_date = $16, status = $17
       WHERE id = $18`,
      [
        parsed.data.loanAccountNo.trim(),
        parsed.data.loanType.trim(),
        parsed.data.dateRelease.trim(),
        parsed.data.maturityDate.trim(),
        parsed.data.loanAmount,
        parsed.data.loanBalance,
        parsed.data.principalDue,
        parsed.data.penaltyDue,
        parsed.data.interest,
        parsed.data.otherCharges,
        parsed.data.total,
        parsed.data.parAge,
        parsed.data.notes ?? "",
        parsed.data.principalDue,
        parsed.data.penaltyDue,
        parsed.data.maturityDate.trim(),
        status,
        loanId
      ]
    );

    return res.json({ message: "Loan updated" });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:loanId", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    if (!Number.isInteger(loanId) || loanId <= 0) {
      return res.status(400).json({ message: "Invalid loan id" });
    }

    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    await query("UPDATE loans SET status = 'closed', closed_reason = 'deleted', closed_at = NOW() WHERE id = $1", [loanId]);

    return res.json({ message: "Loan archived; payment and action taken history retained" });
  } catch (error) {
    return next(error);
  }
});

router.get("/:loanId/payments", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    const result = await query<{
      id: number;
      author_id: number | null;
      loan_id: number;
      amount: string | number;
      or_no: string | null;
      collected_at: string;
      username: string | null;
      payment_status: string | null;
      [column: string]: unknown;
    }>(
      `SELECT
         c.id,
         c.created_by AS author_id,
         c.loan_id,
         c.amount,
         c.or_no,
         c.collected_at,
         c.payment_status,
         COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS username,
         ${PROOF_COLUMNS}
       FROM collections c
       LEFT JOIN users u ON u.id = c.created_by
       LEFT JOIN payment_proofs pp ON pp.payment_id = c.id
       WHERE c.loan_id = $1
       ORDER BY c.collected_at DESC, c.id DESC`,
      [loanId]
    );

    return res.json(
      result.rows.map((row) => ({
        id: row.id,
        canEdit: canManageRemark(user, row.author_id),
        paymentId: formatPaymentId(row.id),
        loanId: row.loan_id,
        amount: toNumber(row.amount),
        orNo: row.or_no ?? "",
        paymentStatus: row.payment_status,
        ...mapProofColumns(row),
        collectedBy: row.username ?? "System",
        collectedAt: row.collected_at
      }))
    );
  } catch (error) {
    return next(error);
  }
});

router.post("/:loanId/payments", authenticate, authorizePermission("add_payments"), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const amount = Number(req.body?.amount ?? 0);
    const orNo = String(req.body?.orNo ?? req.body?.or_no ?? "").trim();
    const collectedAtRaw = String(req.body?.collectedAt ?? "").trim();

    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    const amountError = paymentAmountError(amount);
    if (amountError) {
      return res.status(400).json({ message: amountError });
    }
    // Checked after access, so outsiders get "forbidden" rather than validation details.
    const paymentStatus = req.body?.paymentStatus;
    if (!isPaymentStatus(paymentStatus)) {
      return res.status(400).json({ message: "Choose the payment type: partially paid or settled" });
    }
    // Every payment needs proof from the field: a photo or a file, with where it was recorded.
    const proof = parsePaymentProof(req.body?.proof);
    if (!proof) {
      return res.status(400).json({ message: "Add a photo or an attachment as proof of payment" });
    }

    if (!orNo) {
      return res.status(400).json({ message: "Enter the OR number" });
    }
    if (orNo.length > 80) {
      return res.status(400).json({ message: "OR number is too long" });
    }

    // Blank means now; stored as business wall-clock time like every other timestamp.
    const collectedAt = toBusinessDateTime(collectedAtRaw);
    if (!collectedAt) {
      return res.status(400).json({ message: "Invalid payment date/time" });
    }
    // Idempotency: the same request id (a double tap or a retry) returns the payment already saved.
    const rawRequestId = req.body?.requestId;
    const requestId = typeof rawRequestId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(rawRequestId) ? rawRequestId : null;
    const findSaved = async () => requestId ? (await query<{ id: number; loan_id: number; amount: number; or_no: string | null;
      collected_at: string; payment_status: string; created_by: number | null }>(
      "SELECT id, loan_id, amount, or_no, collected_at, payment_status, created_by FROM collections WHERE request_id = $1 LIMIT 1", [requestId]
    )).rows[0] : undefined;
    const replay = (saved: NonNullable<Awaited<ReturnType<typeof findSaved>>>) => {
      // An id belongs to the payment it first saved; reuse by anyone else, or for another loan, is refused.
      if (Number(saved.loan_id) !== loanId || Number(saved.created_by) !== user.id) {
        return res.status(409).json({ message: "This payment request was already used" });
      }
      return res.status(200).json({
        id: saved.id, paymentId: formatPaymentId(saved.id), loanId, amount: Number(saved.amount), orNo: saved.or_no ?? "",
        paymentStatus: saved.payment_status, collectedBy: user.fullName || user.username, collectedAt: saved.collected_at, replayed: true
      });
    };
    const already = await findSaved();
    if (already) return replay(already);

    let created: { rows: Array<{ id: number }> };
    try {
      created = await withTransaction(async client => {
        const inserted = await client.query<{ id: number }>(
          "INSERT INTO collections (loan_id, amount, or_no, collected_at, payment_status, created_by, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
          [loanId, amount, orNo || null, collectedAt, paymentStatus, user.id, requestId]
        );
        await savePaymentProof(client, inserted.rows[0].id, proof);
        await refreshLoanActionStatus(client, loanId);
        return inserted;
      });
    } catch (error) {
      // Two copies arrived at once: the other one saved it.
      const duplicate = error as { code?: string; sqlMessage?: string };
      if (duplicate.code === "ER_DUP_ENTRY" && duplicate.sqlMessage?.includes("uq_collections_request")) {
        const saved = await findSaved();
        if (saved) return replay(saved);
      }
      throw error;
    }

    return res.status(201).json({
      id: created.rows[0].id,
      paymentId: formatPaymentId(created.rows[0].id),
      loanId,
      amount,
      orNo,
      paymentStatus,
      collectedBy: user.fullName || user.username,
      collectedAt
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:loanId/payments/:paymentId", authenticate, authorize(["super_admin", "branch_admin", "staff", "las"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const paymentId = Number(req.params.paymentId);
    if (!Number.isInteger(loanId) || loanId <= 0 || !Number.isInteger(paymentId) || paymentId <= 0) {
      return res.status(400).json({ message: "Invalid loan or payment id" });
    }

    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT c.created_by, b.branch_id
       FROM collections c
       INNER JOIN loans l ON l.id = c.loan_id
       INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE c.id = $1 AND c.loan_id = $2
       LIMIT 1`,
      [paymentId, loanId]
    );
    const payment = existing.rows[0];
    if (!payment) return res.status(404).json({ message: "Payment not found" });
    assertBranchAccess(user, Number(payment.branch_id ?? 0), "Payment not found");
    if ((user.role === "staff" || user.role === "las") && Number(payment.created_by) !== user.id) {
      return res.status(403).json({ message: "You can only edit your own payments" });
    }

    const amount = Number(req.body?.amount ?? 0);
    const orNo = String(req.body?.orNo ?? req.body?.or_no ?? "").trim();
    const collectedAtRaw = String(req.body?.collectedAt ?? "").trim();
    const amountError = paymentAmountError(amount);
    if (amountError) return res.status(400).json({ message: amountError });
    if (!orNo) return res.status(400).json({ message: "Enter the OR number" });
    if (orNo.length > 80) return res.status(400).json({ message: "OR number is too long" });
    const collectedAt = collectedAtRaw ? toBusinessDateTime(collectedAtRaw) : null;
    if (!collectedAt) return res.status(400).json({ message: "Invalid payment date/time" });
    const paymentStatus = req.body?.paymentStatus;
    if (paymentStatus !== undefined && !isPaymentStatus(paymentStatus)) {
      return res.status(400).json({ message: "Payment type must be partially paid or settled" });
    }
    const proof = parsePaymentProof(req.body?.proof);

    await query(
      `UPDATE collections SET amount = $1, or_no = $2, collected_at = $3, payment_status = COALESCE($4, payment_status) WHERE id = $5`,
      [amount, orNo || null, collectedAt, paymentStatus ?? null, paymentId]
    );
    if (proof) await savePaymentProof({ query }, paymentId, proof);
    // Type or date may have changed which payment is newest.
    await refreshLoanActionStatus({ query }, loanId);
    return res.json({ id: paymentId, paymentId: formatPaymentId(paymentId), loanId, amount, orNo, paymentStatus, collectedAt });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:loanId/penalty", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const penalty = Number(req.body?.penalty ?? -1);

    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    if (!Number.isFinite(penalty) || penalty < 0) {
      return res.status(400).json({ message: "Penalty must be a positive number" });
    }

    await query("UPDATE loans SET penalty_due = $1, penalty = $1 WHERE id = $2", [penalty, loanId]);
    return res.json({ message: "Penalty updated" });
  } catch (error) {
    return next(error);
  }
});

router.get("/:loanId/remarks", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    const result = await query<{
      id: number;
      author_id: number | null;
      loan_id: number;
      remark_text: string;
      remark_category: string;
      created_at: string;
      created_by: string | null;
      attachment_name: string | null;
      [column: string]: unknown;
    }>(
      `SELECT
         lr.id,
         lr.created_by AS author_id,
         lr.loan_id,
         lr.remark_text,
         lr.remark_category,
         lr.created_at,
         COALESCE(NULLIF(TRIM(u.full_name), ''), u.username, 'System') AS created_by,
         ra.file_name AS attachment_name,
         lr.latitude, lr.longitude, lr.location_accuracy, lr.place_name,
         ${PHOTO_COLUMNS}
       FROM loan_remarks lr
       LEFT JOIN users u ON u.id = lr.created_by
       LEFT JOIN remark_attachments ra ON ra.remark_kind = 'loan' AND ra.remark_id = lr.id
       LEFT JOIN remark_photos rp ON rp.remark_kind = 'loan' AND rp.remark_id = lr.id
       WHERE lr.loan_id = $1
       ORDER BY lr.created_at DESC, lr.id DESC`,
      [loanId]
    );

    return res.json(
      result.rows.map((row) => ({
        id: row.id,
        canEdit: canManageRemark(user, row.author_id),
        loanId: row.loan_id,
        remark: row.remark_text,
        remarkCategory: row.remark_category,
        createdAt: row.created_at,
        createdBy: row.created_by ?? "System",
        attachmentName: row.attachment_name,
        ...mapPhotoColumns(row),
        ...mapRemarkLocation(row)
      }))
    );
  } catch (error) {
    return next(error);
  }
});

router.post("/:loanId/remarks", authenticate, authorizePermission("add_remarks"), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const remark = String(req.body?.remark ?? "").trim();
    const category = await resolveRemarkCategory(typeof req.body?.remarkCategory === "string" ? req.body.remarkCategory : undefined);
    const attachment = parseAttachment(req.body?.attachment);
    const photo = parsePhoto(req.body?.photo);
    const location = parseRemarkLocation(req.body?.location);

    const context = await loanContext(loanId);
    if (!context) {
      return res.status(404).json({ message: "Loan not found" });
    }
    assertBranchAccess(user, Number(context.branch_id ?? 0), "Loan not found");

    if (!remark) {
      return res.status(400).json({ message: "Action taken is required" });
    }
    if (remark.length > 2000) {
      return res.status(400).json({ message: "Action taken is too long" });
    }

    const created = await query<{ id: number }>(
      "INSERT INTO loan_remarks (loan_id, remark_text, remark_category, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [loanId, remark, category, user.id]
    );
    await saveRemarkAttachment("loan", created.rows[0].id, attachment);
    await saveRemarkPhoto("loan", created.rows[0].id, photo);
    await saveRemarkLocation("loan_remarks", created.rows[0].id, location);

    return res.status(201).json({
      id: created.rows[0].id,
      loanId,
      remark,
      remarkCategory: category,
      createdBy: user.fullName || user.username,
      attachmentName: attachment?.name ?? null
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:loanId/remarks/:remarkId", authenticate, authorize(["super_admin", "branch_admin", "staff", "las"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const remarkId = Number(req.params.remarkId);
    if (!Number.isInteger(loanId) || loanId <= 0 || !Number.isInteger(remarkId) || remarkId <= 0) {
      return res.status(400).json({ message: "Invalid loan or action taken id" });
    }
    const existing = await query<{ created_by: number | null; branch_id: number | null; remark_category: string | null }>(
      `SELECT lr.created_by, b.branch_id, lr.remark_category
       FROM loan_remarks lr
       INNER JOIN loans l ON l.id = lr.loan_id
       INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE lr.id = $1 AND lr.loan_id = $2
       LIMIT 1`,
      [remarkId, loanId]
    );
    const existingRemark = existing.rows[0];
    if (!existingRemark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(existingRemark.branch_id ?? 0), "Action taken not found");
    if (!canManageRemark(user, existingRemark.created_by)) {
      return res.status(403).json({ message: "You can only edit your own actions taken" });
    }

    const remark = String(req.body?.remark ?? "").trim();
    const category = await resolveRemarkCategory(typeof req.body?.remarkCategory === "string" ? req.body.remarkCategory : undefined, existingRemark.remark_category);
    const attachment = parseAttachment(req.body?.attachment);
    const photo = parsePhoto(req.body?.photo);
    const location = parseRemarkLocation(req.body?.location);
    if (!remark) return res.status(400).json({ message: "Action taken is required" });
    if (remark.length > 2000) return res.status(400).json({ message: "Action taken is too long" });
    await query("UPDATE loan_remarks SET remark_text = $1, remark_category = $2 WHERE id = $3", [remark, category, remarkId]);
    await saveRemarkAttachment("loan", remarkId, attachment);
    await saveRemarkPhoto("loan", remarkId, photo);
    await saveRemarkLocation("loan_remarks", remarkId, location);
    return res.json({ id: remarkId, loanId, remark, remarkCategory: category, attachmentName: attachment?.name });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:loanId/remarks/:remarkId", authenticate, authorize(["super_admin", "branch_admin", "staff", "las"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const remarkId = Number(req.params.remarkId);
    if (!Number.isInteger(loanId) || loanId <= 0 || !Number.isInteger(remarkId) || remarkId <= 0) {
      return res.status(400).json({ message: "Invalid loan or action taken id" });
    }
    const existing = await query<{ created_by: number | null; branch_id: number | null; remark_category: string | null }>(
      `SELECT lr.created_by, b.branch_id, lr.remark_category
       FROM loan_remarks lr
       INNER JOIN loans l ON l.id = lr.loan_id
       INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE lr.id = $1 AND lr.loan_id = $2
       LIMIT 1`,
      [remarkId, loanId]
    );
    const existingRemark = existing.rows[0];
    if (!existingRemark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(existingRemark.branch_id ?? 0), "Action taken not found");
    if (!canManageRemark(user, existingRemark.created_by)) {
      return res.status(403).json({ message: "You can only delete your own actions taken" });
    }
    await withTransaction(async client => {
      await client.query("DELETE FROM remark_attachments WHERE remark_kind = 'loan' AND remark_id = $1", [remarkId]);
      await deleteRemarkPhoto(client, "loan", remarkId);
      await client.query("DELETE FROM loan_remarks WHERE id = $1", [remarkId]);
    });
    return res.json({ message: "Action taken deleted" });
  } catch (error) {
    return next(error);
  }
});

router.get("/:loanId/remarks/:remarkId/attachment", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const remarkId = Number(req.params.remarkId);
    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT lr.created_by, b.branch_id FROM loan_remarks lr
       INNER JOIN loans l ON l.id = lr.loan_id INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE lr.id = $1 AND lr.loan_id = $2 LIMIT 1`, [remarkId, loanId]
    );
    const remark = existing.rows[0];
    if (!remark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(remark.branch_id ?? 0), "Action taken not found");

    const attachment = await getRemarkAttachment("loan", remarkId);
    if (!attachment) return res.status(404).json({ message: "Attachment not found" });
    res.setHeader("Content-Type", servedContentType(attachment.mime_type));
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(attachment.file_name)}`);
    return res.send(attachment.file_data);
  } catch (error) { return next(error); }
});

router.get("/:loanId/remarks/:remarkId/photo", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const ownerId = Number(req.params.loanId);
    const remarkId = Number(req.params.remarkId);
    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT lr.created_by, b.branch_id FROM loan_remarks lr
       INNER JOIN loans l ON l.id = lr.loan_id INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE lr.id = $1 AND lr.loan_id = $2 LIMIT 1`, [remarkId, ownerId]
    );
    const remark = existing.rows[0];
    if (!remark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(remark.branch_id ?? 0), "Action taken not found");
    const photo = await getRemarkPhoto("loan", remarkId);
    if (!photo) return res.status(404).json({ message: "Photo not found" });
    res.setHeader("Content-Type", servedContentType(photo.mime_type));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Disposition", `${canShowInline(photo.mime_type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(photo.file_name)}`);
    return res.send(photo.file_data);
  } catch (error) { return next(error); }
});

router.get("/:loanId/payments/:paymentId/proof", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const loanId = Number(req.params.loanId);
    const paymentId = Number(req.params.paymentId);
    const existing = await query<{ branch_id: number | null }>(
      `SELECT b.branch_id FROM collections c
       INNER JOIN loans l ON l.id = c.loan_id INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE c.id = $1 AND c.loan_id = $2 LIMIT 1`, [paymentId, loanId]
    );
    if (!existing.rows[0]) return res.status(404).json({ message: "Payment not found" });
    assertBranchAccess(user, Number(existing.rows[0].branch_id ?? 0), "Payment not found");
    const proof = await getPaymentProof(paymentId);
    if (!proof) return res.status(404).json({ message: "No proof for this payment" });
    res.setHeader("Content-Type", servedContentType(proof.mime_type));
    res.setHeader("Cache-Control", "private, max-age=3600");
    const disposition = canShowInline(proof.mime_type) ? "inline" : "attachment";
    res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(proof.file_name)}`);
    return res.send(proof.file_data);
  } catch (error) { return next(error); }
});

export { router as loanRouter };
