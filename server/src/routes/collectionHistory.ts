import { Router } from "express";
import { z } from "zod";
import { query } from "../config/db.js";
import { authenticate, type AuthedRequest } from "../middleware/auth.js";
import { getRequestUser, isSuperAdmin, userBranchId } from "../services/access.js";

const router = Router();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
});
const filters = z.object({
  from: date.optional(), to: date.optional(),
  collectorId: z.coerce.number().int().positive().optional(),
  userId: z.coerce.number().int().positive().optional(),
  branchId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(120).optional(),
  type: z.enum(["payments", "remarks"]).optional(),
  export: z.literal("true").optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1)
}).refine(value => !value.from || !value.to || value.from <= value.to);

// Keep actor IDs and resource branches on every activity, including member-only notes.
const activitySql = `
  SELECT c.id, 'payment' AS kind, c.created_by AS collector_id, c.collected_at AS occurred_at,
    c.amount, c.or_no, NULL AS remark, NULL AS category, l.id AS loan_id,
    l.loan_account_no, b.id AS member_id, COALESCE(b.member_name, b.name) AS member_name,
    b.cif_key, b.branch_id, l.loan_type, l.maturity_date, l.status AS loan_status, b.contact_info, b.address,
    c.payment_status, pp.latitude AS geo_latitude, pp.longitude AS geo_longitude, pp.accuracy_m AS geo_accuracy, pp.kind AS proof_kind, pp.file_name AS proof_name, pp.place_name AS geo_place
  FROM collections c JOIN loans l ON l.id = c.loan_id JOIN borrowers b ON b.id = l.borrower_id
  LEFT JOIN payment_proofs pp ON pp.payment_id = c.id
  UNION ALL
  SELECT r.id, 'loan_remark', r.created_by, r.created_at, 0, NULL, r.remark_text,
    r.remark_category, l.id, l.loan_account_no, b.id, COALESCE(b.member_name, b.name), b.cif_key, b.branch_id,
    l.loan_type, l.maturity_date, l.status, b.contact_info, b.address, NULL,
    r.latitude, r.longitude, r.location_accuracy, NULL, NULL, r.place_name
  FROM loan_remarks r JOIN loans l ON l.id = r.loan_id JOIN borrowers b ON b.id = l.borrower_id
  UNION ALL
  SELECT r.id, 'member_remark', r.created_by, r.created_at, 0, NULL, r.remark_text,
    r.remark_category, NULL, NULL, b.id, COALESCE(b.member_name, b.name), b.cif_key, b.branch_id,
    NULL, NULL, NULL, b.contact_info, b.address, NULL,
    r.latitude, r.longitude, r.location_accuracy, NULL, NULL, r.place_name
  FROM borrower_remarks r JOIN borrowers b ON b.id = r.borrower_id`;

router.get("/", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Invalid history filters or date range" });
    const filter = parsed.data;
    const selectedUserId = filter.userId ?? filter.collectorId;
    // Field roles (collectors and LAS) see only their own activity.
    const ownOnly = user.role === "staff" || user.role === "las";
    if (ownOnly && selectedUserId && selectedUserId !== user.id) {
      return res.status(403).json({ message: "You can only view your own history" });
    }
    const params: unknown[] = [];
    const conditions: string[] = [];
    const add = (expression: string, value: unknown) => {
      params.push(value);
      conditions.push(expression.replace("?", `$${params.length}`));
    };
    if (!isSuperAdmin(user)) add("a.branch_id = ?", userBranchId(user));
    if (isSuperAdmin(user) && filter.branchId) add("a.branch_id = ?", filter.branchId);
    if (ownOnly || selectedUserId) add("a.collector_id = ?", ownOnly ? user.id : selectedUserId);
    if (filter.from) add("a.occurred_at >= ?", filter.from);
    if (filter.to) add("a.occurred_at < DATE_ADD(?, INTERVAL 1 DAY)", filter.to);
    if (filter.search) add("LOCATE(?, CONCAT_WS(' ', a.member_name, a.cif_key, a.loan_account_no, a.or_no, a.remark, u.username, u.full_name, br.name)) > 0", filter.search);
    const source = `FROM (${activitySql}) a LEFT JOIN users u ON u.id = a.collector_id
      LEFT JOIN branches br ON br.id = a.branch_id
      LEFT JOIN remark_attachments ra ON ra.remark_id = a.id AND
        ((a.kind = 'loan_remark' AND ra.remark_kind = 'loan') OR (a.kind = 'member_remark' AND ra.remark_kind = 'member'))
      LEFT JOIN remark_photos rp ON rp.remark_id = a.id AND
        ((a.kind = 'loan_remark' AND rp.remark_kind = 'loan') OR (a.kind = 'member_remark' AND rp.remark_kind = 'member'))
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`;
    const summary = await query<{ total: number; amount: number; payments: number; members: number; attachments: number }>(
      `SELECT COUNT(*) AS total, COALESCE(SUM(a.amount), 0) AS amount,
       COALESCE(SUM(a.kind = 'payment'), 0) AS payments, COUNT(DISTINCT a.member_id) AS members,
       COALESCE(SUM(ra.file_name IS NOT NULL), 0) AS attachments ${source}`, params);
    const counts = summary.rows[0];
    const total = filter.type === "payments" ? Number(counts.payments)
      : filter.type === "remarks" ? Number(counts.total) - Number(counts.payments) : Number(counts.total);
    const typeCondition = filter.type === "payments" ? "a.kind = 'payment'"
      : filter.type === "remarks" ? "a.kind IN ('loan_remark', 'member_remark')" : "";
    const rowSource = source + (typeCondition ? ` ${conditions.length ? "AND" : "WHERE"} ${typeCondition}` : "");
    const exportAll = filter.export === "true";
    const pageSize = 15;
    const page = exportAll ? 1 : Math.min(filter.page, Math.max(1, Math.ceil(total / pageSize)));
    const rows = await query(`SELECT a.*, COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS collector_name, u.role AS collector_role, br.name AS branch_name, ra.file_name AS attachment_name,
      rp.id AS photo_id, rp.latitude AS photo_latitude, rp.longitude AS photo_longitude, rp.accuracy_m AS photo_accuracy, rp.captured_at AS photo_captured_at ${rowSource}
      ORDER BY a.occurred_at DESC, a.kind, a.id DESC${exportAll ? "" : ` LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`}`, params);
    return res.json({ items: rows.rows, summary: summary.rows[0], total, page, pageSize: exportAll ? Math.max(total, 1) : pageSize });
  } catch (error) { return next(error); }
});

export { router as collectionHistoryRouter };
