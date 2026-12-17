import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";

const mocks = vi.hoisted(() => ({ query: vi.fn(), user: { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query }));
vi.mock("../src/middleware/auth.js", async () => ({
  ...await vi.importActual<typeof import("../src/middleware/auth.js")>("../src/middleware/auth.js"),
  authenticate: (req: { user: JwtUser }, _res: unknown, next: () => void) => { req.user = mocks.user; next(); }
}));
import { auditLogRouter } from "../src/routes/auditLog.js";
import { AUDIT_KIND_SQL, describeAudit, kindOf } from "../src/services/auditDescriptions.js";

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(auditLogRouter);
  server = await new Promise<Server>(resolve => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
beforeEach(() => {
  mocks.user = { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser;
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string) => sql.includes("COUNT(*)")
    ? { rows: [{ total: 1 }] }
    : { rows: [{ id: 9, occurred_at: "2026-12-17 09:05:00", actor_id: 4, actor_username: "ana", actor_role: "staff", action: "POST /api/loans/:id/payments",
      target_ids: "55", details: JSON.stringify({ amount: 500, paymentStatus: "partial" }), ip: "10.0.0.2", branch_name: "Culasi" }] });
});

describe("GET /audit-log", () => {
  it("is for super admins only", async () => {
    for (const role of ["branch_admin", "staff", "las"]) {
      mocks.user = { id: 2, role, branchId: 3 } as unknown as JwtUser;
      expect((await fetch(base)).status).toBe(403);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("returns entries in plain words with the loan they were about", async () => {
    const response = await fetch(`${base}/?page=1`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.total).toBe(1);
    expect(body.items[0]).toMatchObject({ actorUsername: "ana", branchName: "Culasi", kind: "payments", summary: "Recorded a ₱500.00 payment", loanId: 55 });
  });

  it("filters by person, kind and dates with bound values", async () => {
    await fetch(`${base}/?actorId=4&kind=signin&dateFrom=2026-12-01&dateTo=2026-12-17&page=2`);
    const [sql, params] = mocks.query.mock.calls[1];
    expect(sql).toContain("a.actor_id = $1");
    expect(sql).toContain("a.action LIKE 'auth.%'");
    expect(sql).toContain("a.occurred_at >= $2");
    expect(sql).toContain("a.occurred_at < DATE_ADD($3, INTERVAL 1 DAY)");
    expect(sql).toContain("OFFSET 50");
    expect(params).toEqual([4, "2026-12-01", "2026-12-17"]);
  });

  it("shows 10, 50 or 100 rows a page and nothing else", async () => {
    for (const [asked, limit] of [["10", "LIMIT 10 OFFSET 10"], ["100", "LIMIT 100 OFFSET 100"], ["5000", "LIMIT 50 OFFSET 50"], ["abc", "LIMIT 50 OFFSET 50"]]) {
      mocks.query.mockClear();
      const body = await (await fetch(`${base}/?page=2&pageSize=${asked}`)).json();
      expect(mocks.query.mock.calls[1][0]).toContain(limit);
      expect(body.pageSize).toBe(Number(limit.split(" ")[1]));
    }
  });

  it("ignores unknown kinds and malformed dates instead of putting them in SQL", async () => {
    await fetch(`${base}/?kind=${encodeURIComponent("x' OR 1=1 --")}&dateFrom=yesterday&actorId=abc`);
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).not.toContain("WHERE");
    expect(params).toEqual([]);
  });
});

describe("audit descriptions", () => {
  it("describes sign-ins and failures", () => {
    expect(describeAudit("auth.login")).toBe("Signed in");
    expect(describeAudit("auth.logout")).toBe("Signed out");
    expect(describeAudit("auth.failed", {}, true)).toBe("Failed sign-in: wrong password");
    expect(describeAudit("auth.failed")).toBe("Failed sign-in with an unknown username");
  });

  it("describes uploads, accounts and settings", () => {
    expect(describeAudit("POST /api/loans/bulk", { fileName: "PAR.xls", rows: 2242 })).toBe('Uploaded loans "PAR.xls" (2,242 rows)');
    expect(describeAudit("POST /api/staff", { username: "ben", role: "las" })).toBe('Created account "ben" (LAS)');
    expect(describeAudit("PATCH /api/staff/:id", { active: false })).toBe("Changed an account: turned off");
    expect(describeAudit("DELETE /api/borrowers/bulk", { ids: { count: 3, first: [1, 2, 3] } })).toBe("Deleted 3 members");
    expect(describeAudit("PATCH /api/settings/remark-categories/visited_x", { active: false })).toBe("Turned off an Action Taken category");
    expect(describeAudit("POST /api/something/new")).toBe("POST /api/something/new");
  });

  it("puts each action in the same kind the SQL filter picks", () => {
    const cases: Array<[string, string]> = [
      ["auth.lockout", "signin"], ["POST /api/loans/:id/payments", "payments"], ["DELETE /api/payments/:id", "payments"],
      ["POST /api/loans/:id/remarks", "actions"], ["POST /api/borrowers/:id/remarks", "actions"], ["POST /api/loans/bulk", "uploads"],
      ["POST /api/borrowers/bulk", "uploads"], ["PATCH /api/upload-issues/:id", "uploads"], ["DELETE /api/loans/bulk", "loans"],
      ["PATCH /api/borrowers/:id", "members"], ["POST /api/staff", "accounts"], ["POST /api/branches", "branches"],
      ["PUT /api/settings/remark-categories/order", "settings"]
    ];
    // A tiny evaluator for the LIKE / IN / <> conditions used in AUDIT_KIND_SQL.
    const matches = (sql: string, action: string): boolean => {
      const like = (pattern: string) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`).test(action);
      const expr = sql
        .replace(/action NOT LIKE '([^']*)'/g, (_, p) => String(!like(p)))
        .replace(/action LIKE '([^']*)'/g, (_, p) => String(like(p)))
        .replace(/action IN \(([^)]*)\)/g, (_, list: string) => String(list.split(",").map(item => item.trim().slice(1, -1)).includes(action)))
        .replace(/action <> '([^']*)'/g, (_, p) => String(action !== p))
        .replace(/\bAND\b/g, "&&").replace(/\bOR\b/g, "||");
      return Function(`return ${expr}`)() as boolean;
    };
    for (const [action, kind] of cases) {
      expect(kindOf(action)).toBe(kind);
      const picked = Object.entries(AUDIT_KIND_SQL).filter(([, sql]) => matches(sql, action)).map(([name]) => name);
      expect(picked, action).toEqual([kind]);
    }
  });
});
