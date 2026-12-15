import { Router } from "express";
import { query, withTransaction } from "../config/db.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";
import { getRequestUser, isSuperAdmin, userBranchId } from "../services/access.js";
import { identifierKey, identifierKeySql } from "../services/identifiers.js";
import { MEMBER_STATUSES, nameKey } from "../services/loanUploadValidation.js";

/**
 * The master list of members: the one source of member codes, names, branches and status.
 * Once a branch has one, its delinquent / past due uploads are checked against it and never add
 * or rename members. Only super admins upload it.
 */
const router = Router();

const MAX_ROWS = 50000;
const MAX_LISTED_CHANGES = 500;

interface MasterRowError { row: number; cifKey: string; memberName: string; reason: string }
interface ExistingMember { id: number; cif_key: string; member_name: string | null; branch_id: number | null; member_status: string | null; master_listed_at: string | null }
interface ValidRow { row: number; cifKey: string; memberName: string; branchId: number; status: string }

const text = (value: unknown) => String(value ?? "").trim();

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

    const branches = await query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM branches");
    const branchKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
    const branchByKey = new Map<string, number>();
    for (const branch of branches.rows) {
      const id = Number(branch.id);
      branchByKey.set(branchKey(String(id)), id);
      branchByKey.set(branchKey(branch.code), id);
      branchByKey.set(branchKey(branch.name), id);
      branchByKey.set(branchKey(`${branch.code} - ${branch.name}`), id);
    }
    const branchLabel = (id: number | null) => {
      const branch = branches.rows.find(item => Number(item.id) === Number(id ?? 0));
      return branch ? `${branch.code} - ${branch.name}` : "no branch";
    };

    // Check every row; a code listed twice is an error on each of its rows.
    const errors: MasterRowError[] = [];
    const valid: ValidRow[] = [];
    const rowsByCode = new Map<string, number[]>();
    rows.forEach((row, index) => {
      const key = identifierKey(text(row.cifKey));
      const rowNumber = Number(row.row ?? 0) > 0 ? Number(row.row) : index + 2;
      if (key) rowsByCode.set(key, [...(rowsByCode.get(key) ?? []), rowNumber]);
    });
    rows.forEach((row, index) => {
      const rowNumber = Number(row.row ?? 0) > 0 ? Number(row.row) : index + 2;
      const cifKey = text(row.cifKey).slice(0, 50);
      const memberName = text(row.memberName).replace(/\s+/g, " ").slice(0, 120);
      const branchText = text(row.branch);
      const statusText = text(row.status).toLowerCase() || "active";
      const problems: string[] = [];
      if (!cifKey) problems.push("CIF key is blank");
      if (!memberName) problems.push("Member name is blank");
      const branchId = branchText ? branchByKey.get(branchKey(branchText)) : undefined;
      if (!branchText) problems.push("Branch is blank");
      else if (!branchId) problems.push(`Branch "${branchText}" does not match any branch code or name`);
      if (!(MEMBER_STATUSES as readonly string[]).includes(statusText)) problems.push(`Status "${text(row.status)}" is not one of: ${MEMBER_STATUSES.join(", ")}`);
      const sameCode = cifKey ? rowsByCode.get(identifierKey(cifKey)) ?? [] : [];
      if (sameCode.length > 1) problems.push(`CIF key ${cifKey} is also in row ${sameCode.filter(other => other !== rowNumber).join(", ")}`);
      if (problems.length) errors.push({ row: rowNumber, cifKey, memberName, reason: problems.join("; ") });
      else valid.push({ row: rowNumber, cifKey, memberName, branchId: branchId!, status: statusText });
    });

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

    if (!preview && valid.length) {
      await withTransaction(async (client) => {
        for (const row of valid) {
          const member = existing.get(identifierKey(row.cifKey));
          if (member) {
            // The code is rewritten too, so "123" stored by an old import becomes the list's "000123".
            await client.query(
              `UPDATE borrowers SET cif_key = $1, member_name = $2, name = $2, branch_id = $3, member_status = $4, master_listed_at = NOW()
               WHERE id = $5`,
              [row.cifKey, row.memberName, row.branchId, row.status, member.id]
            );
          } else {
            await client.query(
              `INSERT INTO borrowers (cif_key, branch_id, member_name, contact_info, address, name, phone, email, member_status, master_listed_at)
               VALUES ($1, $2, $3, '', 'NA', $3, '', $4, $5, NOW())`,
              [row.cifKey, row.branchId, row.memberName, `na+${row.cifKey.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}@example.com`, row.status]
            );
          }
        }
      });
    }

    return res.json({
      preview, rowsInFile: rows.length, valid: valid.length, inserted, renamed, moved, statusChanged, unchanged,
      errors: errors.slice(0, 5000), errorCount: errors.length, changes, notInList
    });
  } catch (error) {
    return next(error);
  }
});

export { router as masterListRouter };
