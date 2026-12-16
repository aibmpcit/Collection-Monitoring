import { query, type QueryClient } from "../config/db.js";
import { toBusinessDateTime } from "../config/time.js";
import { identifierKey, identifierKeySql } from "./identifiers.js";
import {
  isHeld, nameKey, validateLoanUpload,
  type ExistingLoan, type KnownMember, type RowValidation, type UploadIssue, type UploadValidationResult
} from "./loanUploadValidation.js";

type Runner = Pick<QueryClient, "query">;
const direct: Runner = { query };

/** Master list columns on members, and the table behind the Upload issues tab. */
export async function ensureUploadValidationSchema(columnExists: (table: string, column: string) => Promise<boolean>) {
  // member_status: active / inactive / resigned / deceased, from the master list.
  // master_listed_at: when the member was last in a master list upload; NULL = never listed.
  if (!(await columnExists("borrowers", "member_status"))) {
    await query("ALTER TABLE borrowers ADD COLUMN member_status VARCHAR(16) NULL, ADD COLUMN master_listed_at DATETIME NULL");
  }
  // last_activity_date: the member's last account movement (LastMoveDate in the savings export).
  if (!(await columnExists("borrowers", "last_activity_date"))) {
    await query("ALTER TABLE borrowers ADD COLUMN last_activity_date DATE NULL");
  }
  // upload_checked_at: when a payment was compared with a loan upload (collection conflicts).
  // Payments recorded before this column existed count as already compared.
  if (!(await columnExists("collections", "upload_checked_at"))) {
    await query("ALTER TABLE collections ADD COLUMN upload_checked_at DATETIME NULL");
    await query("UPDATE collections SET upload_checked_at = NOW()");
  }
  await query(`CREATE TABLE IF NOT EXISTS loan_upload_issues (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    branch_id INT UNSIGNED NOT NULL,
    run_id INT UNSIGNED NULL,
    file_name VARCHAR(255) NULL,
    uploaded_by INT UNSIGNED NULL,
    uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    file_row INT UNSIGNED NOT NULL DEFAULT 0,
    loan_account_no VARCHAR(60) NULL,
    cif_key VARCHAR(50) NULL,
    member_name VARCHAR(120) NULL,
    master_name VARCHAR(120) NULL,
    level VARCHAR(16) NOT NULL,
    codes VARCHAR(255) NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    row_data JSON NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'open',
    note VARCHAR(255) NULL,
    resolved_by INT UNSIGNED NULL,
    resolved_at DATETIME NULL,
    PRIMARY KEY (id), KEY idx_upload_issues_branch_status (branch_id, status, uploaded_at),
    CONSTRAINT fk_upload_issues_branch FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE,
    CONSTRAINT fk_upload_issues_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT fk_upload_issues_resolver FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
  ) ENGINE=InnoDB`);
}

/** Loads what the checks need for this file (members, master list, stored loans) and runs them. */
export async function validateUploadRows(
  rows: Array<Record<string, unknown>>,
  branchId: number,
  branchLabel: (branchId: number | null | undefined) => string,
  runner: Runner = direct,
  firstUpload = false
): Promise<UploadValidationResult> {
  const cifKeys = Array.from(new Set(rows.map(row => identifierKey(String(row.cifKey ?? ""))).filter(Boolean)));
  const accountKeys = Array.from(new Set(rows.map(row => identifierKey(String(row.loanAccountNo ?? ""))).filter(Boolean)));

  const [memberRows, masterRows, loanRows] = await Promise.all([
    cifKeys.length
      ? runner.query<{ cif_key: string; member_name: string | null; branch_id: number | null; member_status: string | null; master_listed_at: string | null }>(
        `SELECT cif_key, member_name, branch_id, member_status, master_listed_at FROM borrowers
         WHERE ${identifierKeySql("cif_key")} IN ($1)`, [cifKeys])
      : Promise.resolve({ rows: [] }),
    runner.query<{ cif_key: string; member_name: string | null; member_status: string | null }>(
      `SELECT cif_key, member_name, member_status FROM borrowers
       WHERE branch_id = $1 AND master_listed_at IS NOT NULL`, [branchId]),
    accountKeys.length
      ? runner.query<{ loan_account_no: string; cif_key: string | null; branch_id: number | null }>(
        `SELECT l.loan_account_no, b.cif_key, b.branch_id FROM loans l INNER JOIN borrowers b ON b.id = l.borrower_id
         WHERE ${identifierKeySql("l.loan_account_no")} IN ($1)`, [accountKeys])
      : Promise.resolve({ rows: [] })
  ]);

  const members = new Map<string, KnownMember>();
  for (const row of memberRows.rows) {
    if (!row.cif_key) continue;
    members.set(identifierKey(row.cif_key), {
      cifKey: row.cif_key, memberName: row.member_name ?? "", branchId: row.branch_id === null ? null : Number(row.branch_id),
      status: row.member_status ?? "", listed: Boolean(row.master_listed_at)
    });
  }
  const masterByName = new Map<string, KnownMember>();
  for (const row of masterRows.rows) {
    if (!row.cif_key || !row.member_name) continue;
    masterByName.set(nameKey(row.member_name), {
      cifKey: row.cif_key, memberName: row.member_name, branchId, status: row.member_status ?? "", listed: true
    });
  }
  const existingLoans = new Map<string, ExistingLoan>();
  for (const row of loanRows.rows) {
    if (!row.loan_account_no) continue;
    existingLoans.set(identifierKey(row.loan_account_no), {
      loanAccountNo: row.loan_account_no, cifKey: row.cif_key ?? "", branchId: row.branch_id === null ? null : Number(row.branch_id)
    });
  }

  return validateLoanUpload(rows, {
    branchId, branchLabel, masterActive: masterRows.rows.length > 0,
    members, masterByName, existingLoans, today: (toBusinessDateTime() ?? "").slice(0, 10), firstUpload
  });
}

export interface HeldUploadRow {
  row: number;
  loanAccountNo: string;
  cifKey: string;
  memberName: string;
  masterName: string;
  level: "error" | "conflict";
  issues: UploadIssue[];
  data: Record<string, unknown>;
}

/** Rows that were not imported, from validation (held) and from the import itself (skipped). */
export function heldRowFrom(result: RowValidation, data: Record<string, unknown>): HeldUploadRow | null {
  if (!isHeld(result.level)) return null;
  return {
    row: result.row, loanAccountNo: result.loanAccountNo, cifKey: result.cifKey, memberName: result.memberName,
    masterName: result.masterName, level: result.level as "error" | "conflict",
    // Warnings on a held row are listed too, after its errors and conflicts.
    issues: [...result.issues].sort((a, b) => rank(b.level) - rank(a.level)), data
  };
}
const rank = (level: string) => (level === "error" ? 3 : level === "conflict" ? 2 : 1);

/**
 * Records a confirmed upload's held rows. The branch's new file is its current list, so issues
 * still open from earlier uploads are closed as "superseded". Collection conflicts stay open: they
 * are about payments already made, which a newer file doesn't answer.
 */
export async function saveUploadIssues(runner: Runner, params: {
  branchId: number; runId: number | null; fileName: string; userId: number; rows: HeldUploadRow[]; supersede: boolean;
}) {
  if (params.supersede) {
    await runner.query(
      "UPDATE loan_upload_issues SET status = 'superseded', resolved_at = NOW() WHERE branch_id = $1 AND status = 'open' AND codes NOT LIKE 'COLLECTION%'",
      [params.branchId]
    );
  }
  for (let start = 0; start < params.rows.length; start += 200) {
    const chunk = params.rows.slice(start, start + 200);
    const values: unknown[] = [];
    const tuples = chunk.map(row => {
      const base = values.length;
      values.push(
        params.branchId, params.runId, params.fileName || null, params.userId, row.row,
        row.loanAccountNo.slice(0, 60) || null, row.cifKey.slice(0, 50) || null, row.memberName.slice(0, 120) || null,
        row.masterName.slice(0, 120) || null, row.level, Array.from(new Set(row.issues.map(issue => issue.code))).join(",").slice(0, 255),
        row.issues.map(issue => issue.message).join("; "), JSON.stringify(row.data)
      );
      return `(${Array.from({ length: 13 }, (_, offset) => `$${base + offset + 1}`).join(", ")})`;
    });
    await runner.query(
      `INSERT INTO loan_upload_issues (branch_id, run_id, file_name, uploaded_by, file_row, loan_account_no, cif_key,
         member_name, master_name, level, codes, message, row_data) VALUES ${tuples.join(", ")}`,
      values
    );
  }
}
