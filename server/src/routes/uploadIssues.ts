import { Router } from "express";
import { z } from "zod";
import { query } from "../config/db.js";
import { authenticate, authorizePermission, type AuthedRequest } from "../middleware/auth.js";
import { getRequestUser, isSuperAdmin, userBranchId } from "../services/access.js";
import { isCollectionIssue } from "../services/collectionConflicts.js";
import { identifierKey, identifierKeySql } from "../services/identifiers.js";
import { ImportRequestError, runLoanImport } from "./loans.js";

/**
 * The Upload issues tab: rows of delinquent / past due uploads that were held (errors and
 * conflicts with the master list) or could not be saved. Anyone who can upload for a branch can
 * see its issues, retry a row after fixing the master list, or ignore it.
 * Collection conflicts (an updated loan whose new balance doesn't match the payments collected
 * since the last upload) were imported already; they are marked checked, with a note.
 */
const router = Router();
const canUpload = authorizePermission("import_collections");

const ISSUE_STATUSES = ["open", "ignored", "resolved", "superseded"] as const;
const listFilters = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  status: z.enum([...ISSUE_STATUSES, "all"]).default("open"),
  level: z.enum(["error", "conflict"]).optional(),
  search: z.string().trim().max(120).optional(),
  branchId: z.coerce.number().int().positive().optional(),
  // Excel export: every matching issue, not one page.
  export: z.literal("true").optional()
});
const MAX_EXPORT_ROWS = 20000;

interface IssueRow {
  id: number; branch_id: number; branch_code: string | null; branch_name: string | null; file_name: string | null;
  uploaded_at: string; uploaded_by_name: string | null; file_row: number; loan_account_no: string | null; cif_key: string | null;
  member_name: string | null; master_name: string | null; level: string; codes: string; message: string; status: string;
  note: string | null; resolved_by_name: string | null; resolved_at: string | null;
}

const ISSUE_SELECT = `SELECT i.id, i.branch_id, br.code AS branch_code, br.name AS branch_name, i.file_name,
    DATE_FORMAT(i.uploaded_at, '%Y-%m-%dT%H:%i:%s') AS uploaded_at, COALESCE(NULLIF(TRIM(up.full_name), ''), up.username) AS uploaded_by_name, i.file_row,
    i.loan_account_no, i.cif_key, i.member_name, i.master_name, i.level, i.codes, i.message, i.status, i.note,
    COALESCE(NULLIF(TRIM(rb.full_name), ''), rb.username) AS resolved_by_name, DATE_FORMAT(i.resolved_at, '%Y-%m-%dT%H:%i:%s') AS resolved_at
  FROM loan_upload_issues i
  LEFT JOIN branches br ON br.id = i.branch_id
  LEFT JOIN users up ON up.id = i.uploaded_by
  LEFT JOIN users rb ON rb.id = i.resolved_by`;

function mapIssue(row: IssueRow) {
  return {
    id: Number(row.id), branchId: Number(row.branch_id),
    branch: row.branch_code ? `${row.branch_code} - ${row.branch_name ?? ""}` : "",
    fileName: row.file_name ?? "", uploadedAt: row.uploaded_at, uploadedBy: row.uploaded_by_name ?? "",
    row: Number(row.file_row ?? 0), loanAccountNo: row.loan_account_no ?? "", cifKey: row.cif_key ?? "",
    memberName: row.member_name ?? "", masterName: row.master_name ?? "", level: row.level,
    codes: row.codes ? row.codes.split(",") : [], message: row.message, status: row.status, note: row.note ?? "",
    resolvedBy: row.resolved_by_name ?? "", resolvedAt: row.resolved_at ?? ""
  };
}

/** One issue the user may act on, or null (another branch's issue answers like a missing one). */
async function scopedIssue(req: AuthedRequest, id: number) {
  const user = getRequestUser(req);
  const result = await query<IssueRow & { row_data: unknown }>(
    `${ISSUE_SELECT.replace("i.status, i.note,", "i.status, i.note, i.row_data,")} WHERE i.id = $1 ${isSuperAdmin(user) ? "" : "AND i.branch_id = $2"} LIMIT 1`,
    isSuperAdmin(user) ? [id] : [id, userBranchId(user)]
  );
  return result.rows[0] ?? null;
}

router.get("/", authenticate, canUpload, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const parsed = listFilters.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Invalid upload issue filters" });
    const filter = parsed.data;
    const params: unknown[] = [];
    const scope: string[] = [];
    const add = (target: string[], expression: string, value: unknown) => {
      params.push(value);
      target.push(expression.replace("?", `$${params.length}`));
    };
    if (!isSuperAdmin(user)) add(scope, "i.branch_id = ?", userBranchId(user));
    else if (filter.branchId) add(scope, "i.branch_id = ?", filter.branchId);
    const conditions = [...scope];
    if (filter.status !== "all") add(conditions, "i.status = ?", filter.status);
    if (filter.level) add(conditions, "i.level = ?", filter.level);
    if (filter.search) add(conditions, "LOCATE(?, CONCAT_WS(' ', i.loan_account_no, i.cif_key, i.member_name, i.master_name, i.message, i.file_name)) > 0", filter.search);
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const order = "ORDER BY i.uploaded_at DESC, i.file_row, i.id";

    if (filter.export === "true") {
      const rows = await query<IssueRow>(`${ISSUE_SELECT} ${where} ${order} LIMIT ${MAX_EXPORT_ROWS}`, params);
      return res.json({ items: rows.rows.map(mapIssue) });
    }

    const counted = await query<{ total: number }>(`SELECT COUNT(*) AS total FROM loan_upload_issues i ${where}`, params);
    const total = Number(counted.rows[0]?.total ?? 0);
    const page = Math.min(filter.page, Math.max(1, Math.ceil(total / filter.pageSize)));
    const [rows, open] = await Promise.all([
      query<IssueRow>(`${ISSUE_SELECT} ${where} ${order} LIMIT ${filter.pageSize} OFFSET ${(page - 1) * filter.pageSize}`, params),
      // Open counts for the tab badge follow the branch scope only.
      query<{ level: string; total: number }>(
        `SELECT i.level, COUNT(*) AS total FROM loan_upload_issues i
         WHERE ${[...scope, "i.status = 'open'"].join(" AND ")} GROUP BY i.level`,
        params.slice(0, scope.length))
    ]);
    const openCount = (level: string) => Number(open.rows.find(row => row.level === level)?.total ?? 0);
    return res.json({
      items: rows.rows.map(mapIssue), total, page, pageSize: filter.pageSize,
      open: { errors: openCount("error"), conflicts: openCount("conflict") }
    });
  } catch (error) {
    return next(error);
  }
});

/** Ignore an issue (with an optional reason) or open it again. */
router.patch("/:issueId", authenticate, canUpload, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const id = Number(req.params.issueId);
    const parsed = z.object({ status: z.enum(["ignored", "open", "resolved"]), note: z.string().trim().max(255).optional() }).safeParse(req.body);
    if (!Number.isInteger(id) || id <= 0 || !parsed.success) return res.status(400).json({ message: "Invalid upload issue change" });
    const issue = await scopedIssue(req, id);
    if (!issue) return res.status(404).json({ message: "Upload issue not found" });
    const collection = isCollectionIssue(issue.codes ?? "");
    // Only a collection conflict is marked checked by hand (and can be reopened after); other rows
    // are resolved by importing them.
    if (parsed.data.status === "resolved" && !collection) {
      return res.status(409).json({ message: "Check this row again to import it" });
    }
    if (issue.status === "superseded" || (issue.status === "resolved" && !(collection && parsed.data.status === "open"))) {
      return res.status(409).json({ message: "This issue is already closed" });
    }
    const closing = parsed.data.status !== "open";
    await query(
      `UPDATE loan_upload_issues SET status = $1, note = $2, resolved_by = $3, resolved_at = ${closing ? "NOW()" : "NULL"} WHERE id = $4`,
      [parsed.data.status, closing ? parsed.data.note || null : null, closing ? user.id : null, id]
    );
    const updated = await scopedIssue(req, id);
    return res.json(mapIssue(updated!));
  } catch (error) {
    return next(error);
  }
});

/**
 * Checks a held row again against the current master list and imports it when it passes.
 * `useMasterName` replaces the file's member name with the master list's (for a name conflict).
 * Loans missing from this one row are never closed.
 */
router.post("/:issueId/retry", authenticate, canUpload, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const id = Number(req.params.issueId);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "Invalid upload issue" });
    const issue = await scopedIssue(req, id);
    if (!issue) return res.status(404).json({ message: "Upload issue not found" });
    if (issue.status !== "open") return res.status(409).json({ message: "Only open issues can be retried" });
    if (isCollectionIssue(issue.codes ?? "")) return res.status(409).json({ message: "This loan was already updated; mark the conflict checked instead" });
    const stored = typeof issue.row_data === "string" ? JSON.parse(issue.row_data) : issue.row_data;
    if (!stored || typeof stored !== "object") return res.status(409).json({ message: "This issue has no saved row to retry" });
    const row = { ...(stored as Record<string, unknown>) };

    if (req.body?.useMasterName === true) {
      const cifKey = String(row.cifKey ?? "");
      const master = cifKey ? await query<{ member_name: string | null }>(
        `SELECT member_name FROM borrowers WHERE ${identifierKeySql("cif_key")} = $1 AND master_listed_at IS NOT NULL LIMIT 1`,
        [identifierKey(cifKey)]) : { rows: [] };
      if (!master.rows[0]?.member_name) return res.status(409).json({ message: "This member is not in the master list" });
      row.memberName = master.rows[0].member_name;
    }

    let result: Awaited<ReturnType<typeof runLoanImport>>;
    try {
      result = await runLoanImport(user, { rows: [row], branchId: issue.branch_id, closeMissing: false },
        { recordRun: false, recordIssues: false });
    } catch (error) {
      if (error instanceof ImportRequestError) return res.status(409).json({ message: error.message });
      throw error;
    }

    const checked = result.validation.rows[0];
    if (result.held > 0 || result.skipped > 0) {
      // Still not importable: keep the issue open with the latest reasons.
      const issues = result.held > 0 ? checked?.issues ?? [] : result.skippedRows.map(skip => ({ code: "NOT_SAVED", level: "error", message: skip.reason }));
      const blocking = issues.filter(item => item.level !== "warning");
      const level = blocking.some(item => item.level === "error") ? "error" : "conflict";
      await query(
        "UPDATE loan_upload_issues SET level = $1, codes = $2, message = $3, master_name = $4, row_data = $5 WHERE id = $6",
        [level, Array.from(new Set(issues.map(item => item.code))).join(",").slice(0, 255), issues.map(item => item.message).join("; "),
          checked?.masterName || issue.master_name || null, JSON.stringify(row), id]
      );
      const updated = await scopedIssue(req, id);
      return res.status(409).json({ message: blocking[0]?.message ?? "This row still can't be imported", issue: mapIssue(updated!) });
    }

    await query(
      "UPDATE loan_upload_issues SET status = 'resolved', note = $1, resolved_by = $2, resolved_at = NOW(), row_data = $3 WHERE id = $4",
      [req.body?.useMasterName === true ? "Imported with the master list name" : "Imported after a retry", user.id, JSON.stringify(row), id]
    );
    const updated = await scopedIssue(req, id);
    return res.json({ issue: mapIssue(updated!), inserted: result.inserted, updated: result.updated });
  } catch (error) {
    return next(error);
  }
});

export { router as uploadIssueRouter };
