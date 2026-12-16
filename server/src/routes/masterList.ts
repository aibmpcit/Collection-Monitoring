import { Router } from "express";
import { query, withTransaction } from "../config/db.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";
import { getRequestUser, isSuperAdmin, userBranchId } from "../services/access.js";
import { identifierKey, identifierKeySql } from "../services/identifiers.js";
import { MEMBER_STATUSES, nameKey } from "../services/loanUploadValidation.js";
import { cleanMemberName } from "../services/memberNames.js";
type Runner = { query: typeof query };

/**
 * The master list of members: the one source of member codes, names, branches and status.
 * Once a branch has one, its delinquent / past due uploads are checked against it and never add
 * or rename members. Only super admins upload it.
 */
const router = Router();

const MAX_ROWS = 50000;
const MAX_LISTED_CHANGES = 500;

interface MasterRowError {
  row: number; cifKey: string; memberName: string; reason: string;
  // Kept so the row can wait in Import Issues: a duplicate code, or a row with a problem of its own.
  kind: "duplicate" | "invalid"; branchText: string; branchId: number | null; status: string; lastActivity: string | null;
}
interface ExistingMember { id: number; cif_key: string; member_name: string | null; branch_id: number | null; member_status: string | null; master_listed_at: string | null }
interface ValidRow { row: number; cifKey: string; memberName: string; branchId: number; branchText: string; status: string; lastActivity: string | null }

const text = (value: unknown) => String(value ?? "").trim();
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Matches a branch as a master list gives it: code, name, "code - name", id, or the savings export's bare number. */
async function loadBranches() {
  const branches = await query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM branches");
  const branchKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const branchByKey = new Map<string, number>();
  // Savings exports give the branch as a bare number ("001", or 1 once Excel drops the zeros):
  // it matches the number in the branch code (BR-001), before any database id.
  const branchByCodeNumber = new Map<number, number>();
  for (const branch of branches.rows) {
    const id = Number(branch.id);
    branchByKey.set(branchKey(String(id)), id);
    branchByKey.set(branchKey(branch.code), id);
    branchByKey.set(branchKey(branch.name), id);
    branchByKey.set(branchKey(`${branch.code} - ${branch.name}`), id);
    const codeDigits = String(branch.code).match(/(\d+)\D*$/)?.[1];
    if (codeDigits) branchByCodeNumber.set(Number(codeDigits), id);
  }
  const findBranch = (value: string) => {
    if (/^\d+$/.test(value) && branchByCodeNumber.has(Number(value))) return branchByCodeNumber.get(Number(value));
    return branchByKey.get(branchKey(value));
  };
  const branchLabel = (id: number | null) => {
    const branch = branches.rows.find(item => Number(item.id) === Number(id ?? 0));
    return branch ? `${branch.code} - ${branch.name}` : "no branch";
  };
  const hasBranch = (id: number) => branches.rows.some(item => Number(item.id) === id);
  return { findBranch, branchLabel, hasBranch };
}

/** Adds the member, or updates the one stored with this code, as the master list says. */
async function saveMember(client: Runner, row: Omit<ValidRow, "row" | "branchText">, member?: ExistingMember) {
  if (member) {
    // The code is rewritten too, so "123" stored by an old import becomes the list's "000123".
    // A blank last activity keeps the stored date.
    await client.query(
      `UPDATE borrowers SET cif_key = $1, member_name = $2, name = $2, branch_id = $3, member_status = $4, master_listed_at = NOW(),
         last_activity_date = COALESCE($5, last_activity_date)
       WHERE id = $6`,
      [row.cifKey, row.memberName, row.branchId, row.status, row.lastActivity, member.id]
    );
  } else {
    await client.query(
      `INSERT INTO borrowers (cif_key, branch_id, member_name, contact_info, address, name, phone, email, member_status, master_listed_at, last_activity_date)
       VALUES ($1, $2, $3, '', 'NA', $3, '', $4, $5, NOW(), $6)`,
      [row.cifKey, row.branchId, row.memberName, `na+${row.cifKey.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}@example.com`, row.status, row.lastActivity]
    );
  }
}

/** Branches with a master list, how many members are listed and when it was last uploaded. */
router.get("/summary", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const scope = isSuperAdmin(user) ? "" : "AND branch_id = $1";
    const result = await query<{ branch_id: number; listed: number; last_listed_at: string | null }>(
      `SELECT branch_id, COUNT(*) AS listed, DATE_FORMAT(MAX(master_listed_at), '%Y-%m-%dT%H:%i:%s') AS last_listed_at
       FROM borrowers WHERE master_listed_at IS NOT NULL AND branch_id IS NOT NULL ${scope} GROUP BY branch_id`,
      isSuperAdmin(user) ? [] : [userBranchId(user)]
    );
    return res.json(result.rows.map(row => ({
      branchId: Number(row.branch_id), listed: Number(row.listed), lastListedAt: row.last_listed_at ?? ""
    })));
  } catch (error) {
    return next(error);
  }
});

/**
 * Uploads the master list. With `preview: true` nothing is saved; the answer lists what would
 * change. Members are matched by code; a member in the list is added, renamed, moved to the
 * listed branch or given the listed status. Members missing from the list are only counted.
 */
router.post("/", authenticate, authorize(["super_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows as Array<Record<string, unknown>> : null;
    if (!rows || rows.length === 0) return res.status(400).json({ message: "This file has no member rows" });
    if (rows.length > MAX_ROWS) return res.status(400).json({ message: `A master list can have at most ${MAX_ROWS} rows` });
    const preview = req.body?.preview === true;

    const { findBranch, branchLabel } = await loadBranches();

    // Check every row on its own first.
    const errors: MasterRowError[] = [];
    const checked: ValidRow[] = [];
    rows.forEach((row, index) => {
      const rowNumber = Number(row.row ?? 0) > 0 ? Number(row.row) : index + 2;
      const cifKey = text(row.cifKey).slice(0, 50);
      const memberName = cleanMemberName(row.memberName).slice(0, 120);
      const branchText = text(row.branch);
      const statusText = text(row.status).toLowerCase() || "active";
      const lastActivityText = text(row.lastActivity);
      const problems: string[] = [];
      if (!cifKey) problems.push("CIF key is blank");
      if (!memberName) problems.push("Member name is blank");
      const branchId = branchText ? findBranch(branchText) : undefined;
      if (!branchText) problems.push("Branch is blank");
      else if (!branchId) problems.push(`Branch "${branchText}" does not match any branch code or name`);
      if (!(MEMBER_STATUSES as readonly string[]).includes(statusText)) problems.push(`Status "${text(row.status)}" is not one of: ${MEMBER_STATUSES.join(", ")}`);
      if (lastActivityText && !ISO_DATE.test(lastActivityText)) problems.push(`Last activity "${lastActivityText}" is not a date`);
      if (problems.length) {
        errors.push({ row: rowNumber, cifKey, memberName, reason: problems.join("; "), kind: "invalid",
          branchText: branchText.slice(0, 120), branchId: branchId ?? null, status: statusText.slice(0, 16), lastActivity: lastActivityText.slice(0, 20) || null });
      } else checked.push({ row: rowNumber, cifKey, memberName, branchId: branchId!, branchText, status: statusText, lastActivity: lastActivityText || null });
    });

    // A member with several savings accounts is listed once per account. Rows with the same code,
    // name, branch and status are one member (keeping the latest activity date); a code whose rows
    // disagree is an error on each of its rows.
    const groups = new Map<string, ValidRow[]>();
    for (const row of checked) {
      const key = identifierKey(row.cifKey);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const valid: ValidRow[] = [];
    let duplicatesMerged = 0;
    for (const group of groups.values()) {
      const [first] = group;
      const agree = group.every(row => nameKey(row.memberName) === nameKey(first.memberName) && row.branchId === first.branchId && row.status === first.status);
      if (!agree) {
        for (const row of group) {
          const others = group.filter(other => other !== row).map(other => other.row).join(", ");
          errors.push({ row: row.row, cifKey: row.cifKey, memberName: row.memberName, reason: `CIF key ${row.cifKey} is also in row ${others} with a different name, branch or status`,
            kind: "duplicate", branchText: row.branchText, branchId: row.branchId, status: row.status, lastActivity: row.lastActivity });
        }
        continue;
      }
      duplicatesMerged += group.length - 1;
      const dates = group.map(row => row.lastActivity).filter((value): value is string => Boolean(value)).sort();
      valid.push({ ...first, lastActivity: dates.at(-1) ?? null });
    }
    errors.sort((a, b) => a.row - b.row);

    // Members already stored with these codes, read in chunks.
    const existing = new Map<string, ExistingMember>();
    const keys = valid.map(row => identifierKey(row.cifKey));
    for (let start = 0; start < keys.length; start += 5000) {
      const found = await query<ExistingMember>(
        `SELECT id, cif_key, member_name, branch_id, member_status, master_listed_at FROM borrowers
         WHERE ${identifierKeySql("cif_key")} IN ($1)`, [keys.slice(start, start + 5000)]);
      found.rows.forEach(member => existing.set(identifierKey(member.cif_key), member));
    }

    let inserted = 0;
    let renamed = 0;
    let moved = 0;
    let statusChanged = 0;
    let unchanged = 0;
    const changes: Array<{ row: number; cifKey: string; kind: "renamed" | "moved" | "status"; from: string; to: string }> = [];
    const note = (change: (typeof changes)[number]) => { if (changes.length < MAX_LISTED_CHANGES) changes.push(change); };
    for (const row of valid) {
      const member = existing.get(identifierKey(row.cifKey));
      if (!member) { inserted += 1; continue; }
      let changed = false;
      if (nameKey(member.member_name ?? "") !== nameKey(row.memberName)) {
        renamed += 1; changed = true;
        note({ row: row.row, cifKey: row.cifKey, kind: "renamed", from: member.member_name ?? "", to: row.memberName });
      }
      if (Number(member.branch_id ?? 0) !== row.branchId) {
        moved += 1; changed = true;
        note({ row: row.row, cifKey: row.cifKey, kind: "moved", from: branchLabel(member.branch_id), to: branchLabel(row.branchId) });
      }
      if ((member.member_status ?? "active") !== row.status) {
        statusChanged += 1; changed = true;
        note({ row: row.row, cifKey: row.cifKey, kind: "status", from: member.member_status ?? "active", to: row.status });
      }
      if (!changed) unchanged += 1;
    }

    // Members of the listed branches that the file leaves out: counted, never changed.
    const listedBranchIds = Array.from(new Set(valid.map(row => row.branchId)));
    const fileKeys = new Set(keys);
    const notInList: Array<{ branchId: number; branch: string; count: number; examples: string[] }> = [];
    if (listedBranchIds.length) {
      const inBranches = await query<{ cif_key: string | null; branch_id: number }>(
        "SELECT cif_key, branch_id FROM borrowers WHERE branch_id IN ($1)", [listedBranchIds]);
      for (const branchId of listedBranchIds) {
        const missing = inBranches.rows.filter(member => Number(member.branch_id) === branchId && !fileKeys.has(identifierKey(member.cif_key)));
        if (missing.length) {
          notInList.push({ branchId, branch: branchLabel(branchId), count: missing.length, examples: missing.slice(0, 10).map(member => member.cif_key ?? "") });
        }
      }
    }

    let issuesSaved = 0;
    if (!preview && (valid.length || errors.length)) {
      const user = getRequestUser(req);
      const fileName = text(req.body?.fileName).slice(0, 255) || null;
      await withTransaction(async (client) => {
        for (const row of valid) await saveMember(client, row, existing.get(identifierKey(row.cifKey)));

        // Rows that could not be saved wait in Import Issues. This file's issues replace the open ones
        // left by an older file for the same branches.
        const branchIds = Array.from(new Set([...valid.map(row => row.branchId), ...errors.map(row => row.branchId)].filter((id): id is number => Boolean(id))));
        await client.query(
          `UPDATE member_import_issues SET status = 'replaced', resolved_at = NOW()
           WHERE status = 'open' AND (branch_id IS NULL${branchIds.length ? " OR branch_id IN ($1)" : ""})`,
          branchIds.length ? [branchIds] : []);
        for (let start = 0; start < errors.length; start += 500) {
          const chunk = errors.slice(start, start + 500);
          await client.query(
            `INSERT INTO member_import_issues (file_name, uploaded_by, file_row, kind, cif_key, member_name, branch_text, branch_id, member_status, last_activity, reason)
             VALUES ${chunk.map((_, index) => `(${Array.from({ length: 11 }, (__, column) => `$${index * 11 + column + 1}`).join(", ")})`).join(", ")}`,
            chunk.flatMap(error => [fileName, user.id, error.row, error.kind, error.cifKey, error.memberName, error.branchText, error.branchId, error.status, error.lastActivity, error.reason]));
        }
        issuesSaved = errors.length;
      });
    }

    return res.json({
      preview, rowsInFile: rows.length, valid: valid.length, duplicatesMerged, inserted, renamed, moved, statusChanged, unchanged,
      errors: errors.slice(0, 5000).map(({ row, cifKey, memberName, reason }) => ({ row, cifKey, memberName, reason })),
      errorCount: errors.length, issuesSaved, changes, notInList
    });
  } catch (error) {
    return next(error);
  }
});

interface IssueRow {
  id: number; file_row: number; kind: string; cif_key: string | null; member_name: string | null; branch_text: string | null;
  branch_id: number | null; member_status: string | null; last_activity: string | null; reason: string; file_name?: string | null; uploaded_at?: string | null;
}

async function openIssue(id: number) {
  const found = await query<IssueRow>("SELECT i.* FROM member_import_issues i WHERE i.id = $1 AND i.status = 'open'", [id]);
  return found.rows[0];
}

/** Open Import Issues, rows of a code listed with different names next to each other. */
router.get("/issues", authenticate, authorize(["super_admin"]), async (_req: AuthedRequest, res, next) => {
  try {
    const { branchLabel } = await loadBranches();
    const found = await query<IssueRow>(
      `SELECT i.id, i.file_row, i.kind, i.cif_key, i.member_name, i.branch_text, i.branch_id, i.member_status, i.last_activity, i.reason, i.file_name,
              DATE_FORMAT(i.uploaded_at, '%Y-%m-%dT%H:%i:%s') AS uploaded_at
       FROM member_import_issues i WHERE i.status = 'open' ORDER BY i.kind, i.cif_key, i.file_row LIMIT 2000`);
    return res.json({ items: found.rows.map(issue => ({
      id: Number(issue.id), row: Number(issue.file_row), kind: issue.kind, cifKey: issue.cif_key ?? "", memberName: issue.member_name ?? "",
      branchText: issue.branch_text ?? "", branchId: issue.branch_id ? Number(issue.branch_id) : null,
      branch: issue.branch_id ? branchLabel(Number(issue.branch_id)) : (issue.branch_text ?? ""),
      reason: issue.reason, fileName: issue.file_name ?? "", uploadedAt: issue.uploaded_at ?? ""
    })) });
  } catch (error) {
    return next(error);
  }
});

/**
 * Saves an issue's row as a member, with any fixes sent (cifKey, memberName, branchId). For a code
 * listed with different names, the chosen row wins and the code's other open rows are closed.
 */
router.post("/issues/:id/resolve", authenticate, authorize(["super_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const issue = await openIssue(Number(req.params.id));
    if (!issue) return res.status(404).json({ message: "This issue is no longer open" });
    const user = getRequestUser(req);
    const { findBranch, hasBranch } = await loadBranches();
    const body = req.body ?? {};
    const cifKey = text(body.cifKey !== undefined ? body.cifKey : issue.cif_key).slice(0, 50);
    const memberName = cleanMemberName(body.memberName !== undefined ? body.memberName : issue.member_name).slice(0, 120);
    const askedBranch = Number(body.branchId ?? 0);
    const branchId = askedBranch > 0 ? (hasBranch(askedBranch) ? askedBranch : undefined)
      : issue.branch_id ? Number(issue.branch_id) : findBranch(text(issue.branch_text));
    const problems: string[] = [];
    if (!cifKey) problems.push("CIF key is blank");
    if (!memberName) problems.push("Member name is blank");
    if (!branchId) problems.push("Choose the member's branch");
    if (problems.length) return res.status(400).json({ message: problems.join("; ") });
    const status = (MEMBER_STATUSES as readonly string[]).includes(text(issue.member_status)) ? text(issue.member_status) : "active";
    const lastActivity = ISO_DATE.test(text(issue.last_activity)) ? text(issue.last_activity) : null;

    const found = await query<ExistingMember>(
      `SELECT id, cif_key, member_name, branch_id, member_status, master_listed_at FROM borrowers WHERE ${identifierKeySql("cif_key")} = $1 LIMIT 1`,
      [identifierKey(cifKey)]);
    await withTransaction(async (client) => {
      await saveMember(client, { cifKey, memberName, branchId: branchId!, status, lastActivity }, found.rows[0]);
      await client.query("UPDATE member_import_issues SET status = 'resolved', note = $1, resolved_by = $2, resolved_at = NOW() WHERE id = $3",
        ["Saved as a member", user.id, issue.id]);
      const original = identifierKey(issue.cif_key);
      if (original) {
        await client.query(
          `UPDATE member_import_issues SET status = 'resolved', note = $1, resolved_by = $2, resolved_at = NOW()
           WHERE status = 'open' AND id <> $3 AND ${identifierKeySql("cif_key")} = $4`,
          ["Another row of this CIF key was used", user.id, issue.id, original]);
      }
    });
    return res.json({ ok: true, cifKey, memberName });
  } catch (error) {
    return next(error);
  }
});

/** Leaves an issue's row out of Members. */
router.post("/issues/:id/ignore", authenticate, authorize(["super_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const issue = await openIssue(Number(req.params.id));
    if (!issue) return res.status(404).json({ message: "This issue is no longer open" });
    await query("UPDATE member_import_issues SET status = 'ignored', resolved_by = $1, resolved_at = NOW() WHERE id = $2", [getRequestUser(req).id, issue.id]);
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

export { router as masterListRouter };
