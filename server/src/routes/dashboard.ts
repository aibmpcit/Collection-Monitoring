import { Router } from "express";
import { query } from "../config/db.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";
import { getRequestUser, isSuperAdmin, toNumber, userBranchId } from "../services/access.js";

const router = Router();

router.get("/metrics", authenticate, async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const params: unknown[] = [];
    const branchFilter = isSuperAdmin(user) ? "" : "AND b.branch_id = $1";
    if (!isSuperAdmin(user)) {
      params.push(userBranchId(user));
    }

    const loans = await query<{ total_portfolio: string | number; total_overdue: string | number; active_loans: number; overdue_loans: number }>(
      `SELECT
         COALESCE(SUM(l.status = 'active'), 0) AS active_loans,
         COALESCE(SUM(l.status = 'overdue'), 0) AS overdue_loans,
         COALESCE(SUM(COALESCE(l.principal_due, l.principal) + l.interest + COALESCE(l.penalty_due, l.penalty) + COALESCE(l.other_charges, 0)), 0) AS total_portfolio,
         COALESCE(SUM(
           CASE WHEN l.status = 'overdue'
             THEN COALESCE(l.principal_due, l.principal) + l.interest + COALESCE(l.penalty_due, l.penalty) + COALESCE(l.other_charges, 0)
             ELSE 0
           END
         ), 0) AS total_overdue
       FROM loans l
       INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE l.status != 'closed' ${branchFilter}`,
      params
    );

    const collections = await query<{ total: string | number }>(
      `SELECT COALESCE(SUM(c.amount), 0) AS total
       FROM collections c
       INNER JOIN loans l ON l.id = c.loan_id
       INNER JOIN borrowers b ON b.id = l.borrower_id
       WHERE DATE(c.collected_at) = CURRENT_DATE
         AND l.status != 'closed'
         ${branchFilter}`,
      params
    );

    return res.json({
      totalPortfolio: toNumber(loans.rows[0]?.total_portfolio ?? 0),
      totalOverdue: toNumber(loans.rows[0]?.total_overdue ?? 0),
      activeLoans: toNumber(loans.rows[0]?.active_loans ?? 0),
      overdueLoans: toNumber(loans.rows[0]?.overdue_loans ?? 0),
      collectionsToday: toNumber(collections.rows[0]?.total ?? 0)
    });
  } catch (error) {
    return next(error);
  }
});

// What a loan still owes, the same sum the metrics above use.
const OWED = "COALESCE(l.principal_due, l.principal) + l.interest + COALESCE(l.penalty_due, l.penalty) + COALESCE(l.other_charges, 0)";

/**
 * One row per branch for the admin Dashboard and the Branches page: open loans, portfolio, overdue,
 * today's collections and how many collectors / LAS recorded anything today. Branch admins get their own branch.
 */
router.get("/branches", authenticate, authorize(["super_admin", "branch_admin"]), async (req: AuthedRequest, res, next) => {
  try {
    const user = getRequestUser(req);
    const scoped = !isSuperAdmin(user);
    const params: unknown[] = scoped ? [userBranchId(user)] : [];
    const memberBranch = scoped ? "AND b.branch_id = $1" : "";
    const userBranch = scoped ? "AND u.branch_id = $1" : "";
    const today = (column: string) => `DATE(${column}) = CURRENT_DATE`;

    const [branches, loans, collected, staff, out] = await Promise.all([
      query<{ id: number; code: string; name: string }>(
        `SELECT br.id, br.code, br.name FROM branches br ${scoped ? "WHERE br.id = $1" : ""} ORDER BY br.name ASC`, params),
      query<{ branch_id: number | null; open_loans: number; overdue_loans: number; portfolio: string | number; overdue: string | number }>(
        `SELECT b.branch_id, COUNT(*) AS open_loans, COALESCE(SUM(l.status = 'overdue'), 0) AS overdue_loans,
           COALESCE(SUM(${OWED}), 0) AS portfolio,
           COALESCE(SUM(CASE WHEN l.status = 'overdue' THEN ${OWED} ELSE 0 END), 0) AS overdue
         FROM loans l JOIN borrowers b ON b.id = l.borrower_id
         WHERE l.status != 'closed' ${memberBranch}
         GROUP BY b.branch_id`, params),
      query<{ branch_id: number | null; amount: string | number; payments: number }>(
        `SELECT b.branch_id, COALESCE(SUM(c.amount), 0) AS amount, COUNT(*) AS payments
         FROM collections c JOIN loans l ON l.id = c.loan_id JOIN borrowers b ON b.id = l.borrower_id
         WHERE ${today("c.collected_at")} ${memberBranch}
         GROUP BY b.branch_id`, params),
      query<{ branch_id: number | null; collectors: number; las: number }>(
        `SELECT u.branch_id, COALESCE(SUM(u.role = 'staff'), 0) AS collectors, COALESCE(SUM(u.role = 'las'), 0) AS las
         FROM users u WHERE u.role IN ('staff', 'las') ${userBranch}
         GROUP BY u.branch_id`, params),
      // Field accounts that recorded a payment or an action taken today.
      query<{ branch_id: number | null; active: number }>(
        `SELECT u.branch_id, COUNT(*) AS active
         FROM users u
         WHERE u.role IN ('staff', 'las') ${userBranch}
           AND (EXISTS (SELECT 1 FROM collections c WHERE c.created_by = u.id AND ${today("c.collected_at")})
             OR EXISTS (SELECT 1 FROM loan_remarks r WHERE r.created_by = u.id AND ${today("r.created_at")})
             OR EXISTS (SELECT 1 FROM borrower_remarks r WHERE r.created_by = u.id AND ${today("r.created_at")}))
         GROUP BY u.branch_id`, params)
    ]);

    const find = <T extends { branch_id: number | null }>(rows: T[], id: number) => rows.find(row => Number(row.branch_id) === Number(id));
    return res.json(branches.rows.map(branch => {
      const loanRow = find(loans.rows, branch.id);
      const todayRow = find(collected.rows, branch.id);
      const staffRow = find(staff.rows, branch.id);
      const portfolio = toNumber(loanRow?.portfolio ?? 0);
      const overdue = toNumber(loanRow?.overdue ?? 0);
      return {
        id: Number(branch.id), code: branch.code, name: branch.name,
        openLoans: toNumber(loanRow?.open_loans ?? 0),
        overdueLoans: toNumber(loanRow?.overdue_loans ?? 0),
        portfolio, overdue,
        // Share of the amount owed that is overdue; 0 when the branch has no open loans.
        overdueRate: portfolio > 0 ? Math.round((overdue / portfolio) * 1000) / 10 : 0,
        collectedToday: toNumber(todayRow?.amount ?? 0),
        paymentsToday: toNumber(todayRow?.payments ?? 0),
        collectors: toNumber(staffRow?.collectors ?? 0),
        las: toNumber(staffRow?.las ?? 0),
        activeToday: toNumber(find(out.rows, branch.id)?.active ?? 0)
      };
    }));
  } catch (error) {
    return next(error);
  }
});

export { router as dashboardRouter };
