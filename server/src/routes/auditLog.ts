import { Router } from "express";
import { query } from "../config/db.js";
import { authenticate, authorize } from "../middleware/auth.js";
import { AUDIT_KIND_SQL, AUDIT_KINDS, describeAudit, kindOf } from "../services/auditDescriptions.js";

// Activity log: who did what, and when, read from audit_log. Super admins only.

const router = Router();
const PAGE_SIZES = [10, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

interface AuditRow {
  id: number; occurred_at: string; actor_id: number | null; actor_username: string | null; actor_name: string | null; actor_role: string | null;
  action: string; target_ids: string | null; details: string | null; ip: string | null; branch_name: string | null;
}

function parseDetails(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try { const value = JSON.parse(text); return value && typeof value === "object" ? value : {}; } catch { return {}; }
}

router.get("/", authenticate, authorize(["super_admin"]), async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(10000, Number.parseInt(String(req.query.page ?? "1"), 10) || 1));
    const requested = Number(req.query.pageSize);
    const pageSize = PAGE_SIZES.includes(requested) ? requested : DEFAULT_PAGE_SIZE;
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace("?", `$${params.length}`)); };

    const actorId = Number(req.query.actorId);
    if (Number.isInteger(actorId) && actorId > 0) add("a.actor_id = ?", actorId);
    const kind = String(req.query.kind ?? "");
    if ((AUDIT_KINDS as readonly string[]).includes(kind)) where.push(AUDIT_KIND_SQL[kind as typeof AUDIT_KINDS[number]].replace(/\baction\b/g, "a.action"));
    const from = String(req.query.dateFrom ?? "");
    const to = String(req.query.dateTo ?? "");
    if (DATE.test(from)) add("a.occurred_at >= ?", from);
    if (DATE.test(to)) add("a.occurred_at < DATE_ADD(?, INTERVAL 1 DAY)", to);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [totalResult, rowsResult] = await Promise.all([
      query<{ total: number }>(`SELECT COUNT(*) AS total FROM audit_log a ${clause}`, params),
      query<AuditRow>(
        `SELECT a.id, a.occurred_at, a.actor_id, a.actor_username, NULLIF(TRIM(u.full_name), '') AS actor_name, a.actor_role, a.action, a.target_ids, a.details, a.ip, b.name AS branch_name
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN branches b ON b.id = u.branch_id
         ${clause}
         ORDER BY a.occurred_at DESC, a.id DESC
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params
      )
    ]);

    const items = rowsResult.rows.map(row => {
      const details = parseDetails(row.details);
      const targetIds = row.target_ids ? row.target_ids.split(",").map(Number).filter(Number.isFinite) : [];
      return {
        id: Number(row.id),
        occurredAt: row.occurred_at,
        actorId: row.actor_id,
        actorUsername: row.actor_username,
        // The account's current full name, when it has one.
        actorName: row.actor_name ?? row.actor_username,
        actorRole: row.actor_role,
        branchName: row.branch_name,
        kind: kindOf(row.action),
        summary: describeAudit(row.action, details, row.actor_id !== null),
        action: row.action,
        // The loan an action was about, so the page can link to it.
        loanId: row.action.includes(" /api/loans/:id") && targetIds[0] ? targetIds[0] : null,
        ip: row.ip
      };
    });
    return res.json({ items, page, pageSize, total: Number(totalResult.rows[0]?.total ?? 0) });
  } catch (error) { return next(error); }
});

/** Everyone who appears in the log, for the person filter (including deleted accounts). */
router.get("/actors", authenticate, authorize(["super_admin"]), async (_req, res, next) => {
  try {
    const result = await query<{ actor_id: number; actor_username: string | null }>(
      `SELECT a.actor_id, COALESCE(NULLIF(TRIM(MAX(u.full_name)), ''), MAX(a.actor_username)) AS actor_username
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.actor_id IS NOT NULL GROUP BY a.actor_id ORDER BY actor_username`
    );
    return res.json(result.rows.map(row => ({ id: Number(row.actor_id), username: row.actor_username ?? `Account ${row.actor_id}` })));
  } catch (error) { return next(error); }
});

export { router as auditLogRouter };
