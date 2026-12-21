import { canShowInline, servedContentType } from "../services/fileTypes.js";
import { Router } from "express";
import { resolveRemarkCategory } from "../services/remarkCategories.js";
import { cleanMemberName } from "../services/memberNames.js";
import { z } from "zod";
import { query, withTransaction } from "../config/db.js";
import { authenticate, authorize, authorizePermission, type AuthedRequest } from "../middleware/auth.js";
import {
  assertBranchAccess,
  canManageRemark,
  getRequestUser,
  isSuperAdmin,
  userBranchId
} from "../services/access.js";
import { getRemarkAttachment, parseAttachment, saveRemarkAttachment } from "../services/remarkAttachments.js";
import { mapRemarkLocation, parseRemarkLocation, saveRemarkLocation } from "../services/fieldEvidence.js";
import { deleteRemarkPhoto, getRemarkPhoto, mapPhotoColumns, parsePhoto, PHOTO_COLUMNS, saveRemarkPhoto } from "../services/remarkPhotos.js";
import { identifierKey, identifierKeySql } from "../services/identifiers.js";

const router = Router();

const borrowerSchema = z.object({
  cifKey: z.string().trim().min(2),
  // Stray commas (", JUAN") are dropped before the length check.
  memberName: z.string().transform(cleanMemberName).pipe(z.string().min(2)),
  contactInfo: z.string().trim().min(7),
  address: z.string().trim().min(5),
  branchId: z.coerce.number().int().positive().optional()
});

const borrowerImportSchema = z.object({
  cifKey: z.string().trim().min(2),
  // Stray commas (", JUAN") are dropped before the length check.
  memberName: z.string().transform(cleanMemberName).pipe(z.string().min(2)),
  contactInfo: z.string().trim().default(""),
  // Blank keeps an existing member's address; new members get "NA".
  address: z.string().trim().default(""),
  branchId: z.coerce.number().int().positive().optional()
});

type BorrowerImportPayload = z.infer<typeof borrowerImportSchema>;

type NormalizedBorrowerImportRow = {
  cifKey: string;
  branchId: number;
  memberName: string;
  contactInfo: string;
  address: string;
  email: string;
};

function borrowerEmail(cifKey: string): string {
  return `na+${cifKey.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}@example.com`;
}

async function borrowerBranchId(borrowerId: number): Promise<number | null> {
  const result = await query<{ branch_id: number | null }>("SELECT branch_id FROM borrowers WHERE id = $1 LIMIT 1", [borrowerId]);
  if (result.rowCount === 0) return null;
  return result.rows[0].branch_id;
}

router.get("/", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const params: unknown[] = [];
    const where = isSuperAdmin(user) ? "" : "WHERE b.branch_id = $1";
    if (!isSuperAdmin(user)) {
      params.push(userBranchId(user));
    }

    const result = await query<{
      id: number;
      cif_key: string | null;
      branch_id: number | null;
      branch_name: string | null;
      member_name: string | null;
      contact_info: string | null;
      address: string | null;
      name: string | null;
      phone: string | null;
      email: string | null;
      last_activity_date: string | null;
      loan_id: number | null;
      borrower_id: number | null;
      loan_account_no: string | null;
      loan_type: string | null;
      date_release: string | null;
      maturity_date: string | null;
      loan_amount: string | number | null;
      principal_due: string | number | null;
      penalty_due: string | number | null;
      other_charges: string | number | null;
      par_age: number | null;
      notes: string | null;
      principal: string | number | null;
      interest: string | number | null;
      penalty: string | number | null;
      due_date: string | null;
      status: "active" | "closed" | "overdue" | null;
    }>(
      `SELECT
         b.id,
         b.cif_key,
         b.branch_id,
         br.name AS branch_name,
         b.member_name,
         b.contact_info,
         b.address,
         b.name,
         b.phone,
         b.email,
         DATE_FORMAT(b.last_activity_date, '%Y-%m-%d') AS last_activity_date,
         latest.loan_id,
         latest.borrower_id,
         latest.loan_account_no,
         latest.loan_type,
         latest.date_release,
         latest.maturity_date,
         latest.loan_amount,
         latest.principal_due,
         latest.penalty_due,
         latest.other_charges,
         latest.par_age,
         latest.notes,
         latest.principal,
         latest.interest,
         latest.penalty,
         latest.due_date,
         latest.status
       FROM borrowers b
       LEFT JOIN branches br ON br.id = b.branch_id
       LEFT JOIN LATERAL (
         SELECT
           l.id AS loan_id,
           l.borrower_id,
           l.loan_account_no,
           l.loan_type,
           l.date_release,
           l.maturity_date,
           l.loan_amount,
           l.principal_due,
           l.penalty_due,
           l.other_charges,
           l.par_age,
           l.notes,
           l.principal,
           l.interest,
           l.penalty,
           l.due_date,
           l.status
         FROM loans l
         WHERE l.borrower_id = b.id
         ORDER BY l.id DESC
         LIMIT 1
       ) latest ON TRUE
       ${where}
       ORDER BY COALESCE(b.member_name, b.name) ASC`
      ,
      params
    );

    return res.json(
      result.rows.map((row) => ({
        id: row.id,
        cifKey: row.cif_key ?? "",
        branchId: row.branch_id,
        branchName: row.branch_name ?? "",
        memberName: row.member_name ?? row.name ?? "",
        contactInfo: row.contact_info ?? row.phone ?? "",
        address: row.address ?? "",
        name: row.name ?? row.member_name ?? "",
        phone: row.phone ?? row.contact_info ?? "",
        email: row.email ?? "",
        lastActivityDate: row.last_activity_date ?? "",
        latestLoan: row.loan_id
          ? {
              id: row.loan_id,
              borrowerId: row.borrower_id!,
              loanAccountNo: row.loan_account_no ?? "",
              loanType: row.loan_type ?? "",
              dateRelease: row.date_release ?? row.due_date ?? "",
              maturityDate: row.maturity_date ?? row.due_date ?? "",
              loanAmount: Number(row.loan_amount ?? row.principal ?? 0),
              principalDue: Number(row.principal_due ?? row.principal ?? 0),
              penaltyDue: Number(row.penalty_due ?? row.penalty ?? 0),
              otherCharges: Number(row.other_charges ?? 0),
              parAge: row.par_age ?? 0,
              notes: row.notes ?? "",
              principal: Number(row.principal_due ?? row.principal ?? 0),
              interest: Number(row.interest ?? 0),
              penalty: Number(row.penalty_due ?? row.penalty ?? 0),
              dueDate: row.due_date ?? "",
              status: row.status ?? "active"
            }
          : undefined
      }))
    );
  } catch (error) {
    return next(error);
  }
});

router.post("/", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const parsed = borrowerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid borrower payload" });
    }

    const branchId = isSuperAdmin(user) ? Number(parsed.data.branchId ?? 0) : userBranchId(user);
    if (branchId <= 0) {
      return res.status(400).json({ message: "Invalid borrower payload" });
    }

    const inserted = await query<{ id: number }>(
      `INSERT INTO borrowers (cif_key, branch_id, member_name, contact_info, address, name, phone, email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        parsed.data.cifKey.trim(),
        branchId,
        parsed.data.memberName.trim(),
        parsed.data.contactInfo.trim(),
        parsed.data.address.trim(),
        parsed.data.memberName.trim(),
        parsed.data.contactInfo.trim(),
        borrowerEmail(parsed.data.cifKey)
      ]
    );

    return res.status(201).json({
      id: inserted.rows[0].id,
      cifKey: parsed.data.cifKey.trim(),
      branchId,
      memberName: parsed.data.memberName.trim(),
      contactInfo: parsed.data.contactInfo.trim(),
      address: parsed.data.address.trim(),
      name: parsed.data.memberName.trim(),
      phone: parsed.data.contactInfo.trim(),
      email: borrowerEmail(parsed.data.cifKey)
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/bulk", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
    if (!rows || rows.length === 0) {
      return res.status(400).json({ message: "No member rows provided" });
    }

    const normalizedRows: NormalizedBorrowerImportRow[] = [];

    for (const row of rows as unknown[]) {
      const result = borrowerImportSchema.safeParse(row);
      if (!result.success) continue;

      const payload: BorrowerImportPayload = result.data;
      const branchId = isSuperAdmin(user) ? Number(payload.branchId ?? 0) : userBranchId(user);
      if (branchId <= 0) continue;

      const cifKey = payload.cifKey.trim();
      const memberName = payload.memberName.trim();
      const contactInfo = payload.contactInfo.trim();
      const address = payload.address.trim();

      normalizedRows.push({
        cifKey,
        branchId,
        memberName,
        contactInfo,
        address,
        email: borrowerEmail(cifKey)
      });
    }

    if (normalizedRows.length === 0) {
      return res.status(400).json({ message: "No valid member rows provided" });
    }

    // Last row wins when the same member appears twice in one file.
    const uniqueRows = Array.from(
      normalizedRows.reduce((map: Map<string, NormalizedBorrowerImportRow>, row: NormalizedBorrowerImportRow) => {
        map.set(identifierKey(row.cifKey), row);
        return map;
      }, new Map<string, NormalizedBorrowerImportRow>()).values()
    );

    const [existingResult, branchResult] = await Promise.all([
      query<{ id: number; cif_key: string; branch_id: number | null; contact_info: string | null; address: string | null }>(
        `SELECT id, cif_key, branch_id, contact_info, address FROM borrowers WHERE ${identifierKeySql("cif_key")} IN ($1)`,
        [uniqueRows.map((row) => identifierKey(row.cifKey))]
      ),
      query<{ id: number; code: string; name: string }>("SELECT id, code, name FROM branches")
    ]);
    const existingByKey = new Map(existingResult.rows.map((row) => [identifierKey(row.cif_key), row]));
    const branchLabel = (branchId: number) => {
      const branch = branchResult.rows.find((item) => Number(item.id) === branchId);
      return branch ? `${branch.code} - ${branch.name}` : "another branch";
    };

    let inserted = 0;
    let updated = 0;
    const skippedRows: Array<{ cifKey: string; reason: string }> = [];
    for (const row of uniqueRows) {
      const existing = existingByKey.get(identifierKey(row.cifKey));
      if (!existing) {
        await query(
          `INSERT INTO borrowers (cif_key, branch_id, member_name, contact_info, address, name, phone, email)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [row.cifKey, row.branchId, row.memberName, row.contactInfo, row.address || "NA", row.memberName, row.contactInfo, row.email]
        );
        inserted += 1;
        continue;
      }
      // An import never moves a member between branches; that would bypass branch access.
      if (existing.branch_id && Number(existing.branch_id) !== row.branchId) {
        skippedRows.push({ cifKey: row.cifKey, reason: `Member ${existing.cif_key} belongs to ${branchLabel(Number(existing.branch_id))}; import it under that branch` });
        continue;
      }
      // Blank cells keep what is stored; the code is rewritten so "123" becomes the file's "000123".
      const contactInfo = row.contactInfo || existing.contact_info || "";
      const address = row.address || existing.address || "NA";
      await query(
        `UPDATE borrowers
         SET cif_key = $1, branch_id = $2, member_name = $3, contact_info = $4, address = $5, name = $6, phone = $7, email = $8
         WHERE id = $9`,
        [row.cifKey, row.branchId, row.memberName, contactInfo, address, row.memberName, contactInfo, row.email, existing.id]
      );
      updated += 1;
    }

    return res.json({ inserted, updated, skipped: skippedRows.length, skippedRows });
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
      return res.status(400).json({ message: "No member ids provided" });
    }

    let deleted = 0;
    const skipped: Array<{ id: number; reason: string }> = [];

    for (const borrowerId of ids) {
      const owner = await query<{ branch_id: number | null }>("SELECT branch_id FROM borrowers WHERE id = $1 LIMIT 1", [borrowerId]);
      if (owner.rowCount === 0) {
        skipped.push({ id: borrowerId, reason: "not_found" });
        continue;
      }

      try {
        assertBranchAccess(user, Number(owner.rows[0].branch_id ?? 0));
      } catch {
        skipped.push({ id: borrowerId, reason: "not_found" }); // another branch's record counts as missing
        continue;
      }

      const loanCount = await query<{ total: string }>("SELECT COUNT(*) AS total FROM loans WHERE borrower_id = $1", [borrowerId]);
      if (Number(loanCount.rows[0]?.total ?? 0) > 0) {
        skipped.push({ id: borrowerId, reason: "has_loan_history" });
        continue;
      }

      await query("DELETE FROM borrowers WHERE id = $1", [borrowerId]);
      deleted += 1;
    }

    return res.json({ deleted, skipped });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:borrowerId", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    if (!Number.isInteger(borrowerId) || borrowerId <= 0) {
      return res.status(400).json({ message: "Invalid borrower id" });
    }

    const parsed = borrowerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid borrower payload" });
    }

    const branchId = await borrowerBranchId(borrowerId);
    if (branchId == null) {
      return res.status(404).json({ message: "Borrower not found" });
    }
    assertBranchAccess(user, branchId, "Borrower not found");

    await query(
      `UPDATE borrowers
       SET cif_key = $1, member_name = $2, contact_info = $3, address = $4, name = $5, phone = $6, email = $7
       WHERE id = $8`,
      [
        parsed.data.cifKey.trim(),
        parsed.data.memberName.trim(),
        parsed.data.contactInfo.trim(),
        parsed.data.address.trim(),
        parsed.data.memberName.trim(),
        parsed.data.contactInfo.trim(),
        borrowerEmail(parsed.data.cifKey),
        borrowerId
      ]
    );

    return res.json({
      id: borrowerId,
      cifKey: parsed.data.cifKey.trim(),
      memberName: parsed.data.memberName.trim(),
      contactInfo: parsed.data.contactInfo.trim(),
      address: parsed.data.address.trim(),
      name: parsed.data.memberName.trim(),
      phone: parsed.data.contactInfo.trim(),
      email: borrowerEmail(parsed.data.cifKey)
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:borrowerId", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    if (!Number.isInteger(borrowerId) || borrowerId <= 0) {
      return res.status(400).json({ message: "Invalid borrower id" });
    }

    const branchId = await borrowerBranchId(borrowerId);
    if (branchId == null) {
      return res.status(404).json({ message: "Borrower not found" });
    }
    assertBranchAccess(user, branchId, "Borrower not found");

    const loanCount = await query<{ total: string }>("SELECT COUNT(*) AS total FROM loans WHERE borrower_id = $1", [borrowerId]);
    if (Number(loanCount.rows[0]?.total ?? 0) > 0) {
      return res.status(409).json({ message: "Cannot delete borrower with loan history, including closed loans hidden from the main loan list" });
    }

    await query("DELETE FROM borrowers WHERE id = $1", [borrowerId]);
    return res.json({ message: "Borrower deleted" });
  } catch (error) {
    return next(error);
  }
});

router.get("/:borrowerId/remarks", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    if (!Number.isInteger(borrowerId) || borrowerId <= 0) {
      return res.status(400).json({ message: "Invalid borrower id" });
    }

    const branchId = await borrowerBranchId(borrowerId);
    if (branchId == null) {
      return res.status(404).json({ message: "Borrower not found" });
    }
    assertBranchAccess(user, branchId, "Borrower not found");

    const result = await query<{
      id: number;
      borrower_id: number;
      remark_text: string;
      remark_category: string;
      created_at: string;
      username: string | null;
      attachment_name: string | null;
      author_id: number | null;
      [column: string]: unknown;
    }>(
      `SELECT
         br.id,
         br.created_by AS author_id,
         br.borrower_id,
         br.remark_text,
         br.remark_category,
         br.created_at,
         COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS username,
         ra.file_name AS attachment_name,
         br.latitude, br.longitude, br.location_accuracy, br.place_name,
         ${PHOTO_COLUMNS}
       FROM borrower_remarks br
       LEFT JOIN users u ON u.id = br.created_by
       LEFT JOIN remark_attachments ra ON ra.remark_kind = 'member' AND ra.remark_id = br.id
       LEFT JOIN remark_photos rp ON rp.remark_kind = 'member' AND rp.remark_id = br.id
       WHERE br.borrower_id = $1
       ${user.role === "staff" ? "AND br.created_by = $2" : ""}
       ORDER BY br.created_at DESC, br.id DESC`,
      user.role === "staff" ? [borrowerId, user.id] : [borrowerId]
    );

    return res.json(
      result.rows.map((row) => ({
        id: row.id,
        borrowerId: row.borrower_id,
        remark: row.remark_text,
        remarkCategory: row.remark_category,
        createdAt: row.created_at,
        createdBy: row.username ?? "System",
        canEdit: canManageRemark(user, row.author_id),
        attachmentName: row.attachment_name,
        ...mapPhotoColumns(row),
        ...mapRemarkLocation(row)
      }))
    );
  } catch (error) {
    return next(error);
  }
});

router.post("/:borrowerId/remarks", authenticate, authorizePermission("add_remarks"), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    const remark = String(req.body?.remark ?? "").trim();
    if (!Number.isInteger(borrowerId) || borrowerId <= 0) {
      return res.status(400).json({ message: "Invalid borrower id" });
    }
    if (!remark) {
      return res.status(400).json({ message: "Action taken is required" });
    }

    const branchId = await borrowerBranchId(borrowerId);
    if (branchId == null) {
      return res.status(404).json({ message: "Borrower not found" });
    }
    assertBranchAccess(user, branchId, "Borrower not found");

    const category = await resolveRemarkCategory(typeof req.body?.remarkCategory === "string" ? req.body.remarkCategory : undefined);
    const attachment = parseAttachment(req.body?.attachment);
    const photo = parsePhoto(req.body?.photo);
    const location = parseRemarkLocation(req.body?.location);
    const created = await query<{ id: number }>(
      "INSERT INTO borrower_remarks (borrower_id, remark_text, remark_category, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [borrowerId, remark, category, user.id]
    );
    await saveRemarkAttachment("member", created.rows[0].id, attachment);
    await saveRemarkPhoto("member", created.rows[0].id, photo);
    await saveRemarkLocation("borrower_remarks", created.rows[0].id, location);

    return res.status(201).json({
      id: created.rows[0].id,
      borrowerId,
      remark,
      remarkCategory: category,
      createdBy: user.fullName || user.username,
      attachmentName: attachment?.name ?? null
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:borrowerId/remarks/:remarkId", authenticate, authorize(["super_admin", "branch_admin", "staff", "las"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    const remarkId = Number(req.params.remarkId);
    if (!Number.isInteger(borrowerId) || borrowerId <= 0 || !Number.isInteger(remarkId) || remarkId <= 0) {
      return res.status(400).json({ message: "Invalid member or action taken id" });
    }
    const existing = await query<{ created_by: number | null; branch_id: number | null; remark_category: string | null }>(
      `SELECT br.created_by, b.branch_id, br.remark_category
       FROM borrower_remarks br
       INNER JOIN borrowers b ON b.id = br.borrower_id
       WHERE br.id = $1 AND br.borrower_id = $2
       LIMIT 1`,
      [remarkId, borrowerId]
    );
    const existingRemark = existing.rows[0];
    if (!existingRemark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(existingRemark.branch_id ?? 0), "Action taken not found");
    if (!canManageRemark(user, existingRemark.created_by)) {
      return res.status(403).json({ message: "You can only edit your own actions taken" });
    }

    const remark = String(req.body?.remark ?? "").trim();
    if (!remark) return res.status(400).json({ message: "Action taken is required" });
    if (remark.length > 2000) return res.status(400).json({ message: "Action taken is too long" });
    const category = await resolveRemarkCategory(typeof req.body?.remarkCategory === "string" ? req.body.remarkCategory : undefined, existingRemark.remark_category);
    const attachment = parseAttachment(req.body?.attachment);
    const photo = parsePhoto(req.body?.photo);
    const location = parseRemarkLocation(req.body?.location);
    await query("UPDATE borrower_remarks SET remark_text = $1, remark_category = $2 WHERE id = $3", [remark, category, remarkId]);
    await saveRemarkAttachment("member", remarkId, attachment);
    await saveRemarkPhoto("member", remarkId, photo);
    await saveRemarkLocation("borrower_remarks", remarkId, location);
    return res.json({ id: remarkId, borrowerId, remark, remarkCategory: category, attachmentName: attachment?.name });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:borrowerId/remarks/:remarkId", authenticate, authorize(["super_admin", "branch_admin", "staff", "las"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    const remarkId = Number(req.params.remarkId);
    if (!Number.isInteger(borrowerId) || borrowerId <= 0 || !Number.isInteger(remarkId) || remarkId <= 0) {
      return res.status(400).json({ message: "Invalid member or action taken id" });
    }
    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT br.created_by, b.branch_id
       FROM borrower_remarks br
       INNER JOIN borrowers b ON b.id = br.borrower_id
       WHERE br.id = $1 AND br.borrower_id = $2
       LIMIT 1`,
      [remarkId, borrowerId]
    );
    const existingRemark = existing.rows[0];
    if (!existingRemark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(existingRemark.branch_id ?? 0), "Action taken not found");
    if (!canManageRemark(user, existingRemark.created_by)) {
      return res.status(403).json({ message: "You can only delete your own actions taken" });
    }
    await withTransaction(async client => {
      await client.query("DELETE FROM remark_attachments WHERE remark_kind = 'member' AND remark_id = $1", [remarkId]);
      await deleteRemarkPhoto(client, "member", remarkId);
      await client.query("DELETE FROM borrower_remarks WHERE id = $1", [remarkId]);
    });
    return res.json({ message: "Action taken deleted" });
  } catch (error) {
    return next(error);
  }
});

router.get("/:borrowerId/remarks/:remarkId/attachment", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const borrowerId = Number(req.params.borrowerId);
    const remarkId = Number(req.params.remarkId);
    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT br.created_by, b.branch_id FROM borrower_remarks br
       INNER JOIN borrowers b ON b.id = br.borrower_id
       WHERE br.id = $1 AND br.borrower_id = $2 LIMIT 1`, [remarkId, borrowerId]
    );
    const remark = existing.rows[0];
    if (!remark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(remark.branch_id ?? 0), "Action taken not found");
    if (user.role === "staff" && Number(remark.created_by) !== user.id) return res.status(403).json({ message: "Forbidden" });
    const attachment = await getRemarkAttachment("member", remarkId);
    if (!attachment) return res.status(404).json({ message: "Attachment not found" });
    res.setHeader("Content-Type", servedContentType(attachment.mime_type));
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(attachment.file_name)}`);
    return res.send(attachment.file_data);
  } catch (error) { return next(error); }
});

router.get("/:borrowerId/remarks/:remarkId/photo", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const ownerId = Number(req.params.borrowerId);
    const remarkId = Number(req.params.remarkId);
    const existing = await query<{ created_by: number | null; branch_id: number | null }>(
      `SELECT br.created_by, b.branch_id FROM borrower_remarks br
       INNER JOIN borrowers b ON b.id = br.borrower_id
       WHERE br.id = $1 AND br.borrower_id = $2 LIMIT 1`, [remarkId, ownerId]
    );
    const remark = existing.rows[0];
    if (!remark) return res.status(404).json({ message: "Action taken not found" });
    assertBranchAccess(user, Number(remark.branch_id ?? 0), "Action taken not found");
    if (user.role === "staff" && Number(remark.created_by) !== user.id) return res.status(403).json({ message: "Forbidden" });
    const photo = await getRemarkPhoto("member", remarkId);
    if (!photo) return res.status(404).json({ message: "Photo not found" });
    res.setHeader("Content-Type", servedContentType(photo.mime_type));
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Disposition", `${canShowInline(photo.mime_type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(photo.file_name)}`);
    return res.send(photo.file_data);
  } catch (error) { return next(error); }
});

export { router as borrowerRouter };
