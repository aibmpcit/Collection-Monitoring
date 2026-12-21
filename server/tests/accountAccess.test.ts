import express from "express";
import type { Server } from "node:http";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";

const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn() }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query, withTransaction: mocks.transaction }));
import { staffRouter } from "../src/routes/staff.js";
import { loanRouter } from "../src/routes/loans.js";
import { authenticate, authorizePermission } from "../src/middleware/auth.js";

let server: Server;
let base: string;
let current: JwtUser;
let writes: Array<{ sql: string; params: unknown[] }>;
let originalSecret: string | undefined;
beforeAll(async () => {
  originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "test-account-permissions-only";
  const app = express();
  app.use(express.json());
  app.use("/staff", staffRouter);
  app.use("/loans", loanRouter);
  app.get("/permission", authenticate, authorizePermission("import_collections"), (_req, res) => res.json({ ok: true }));
  server = await new Promise<Server>(resolve => { const listener = app.listen(0, "127.0.0.1", () => resolve(listener)); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (originalSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalSecret;
});
beforeEach(() => {
  current = { id: 1, username: "admin", role: "super_admin", branchId: null };
  writes = [];
  mocks.query.mockReset().mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("SELECT id, username, full_name, role, branch_id, permissions")) {
      return { rows: [{ ...current, branch_id: current.branchId, permissions: JSON.stringify(current.permissions ?? {}) }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id, role FROM users")) return { rows: [{ id: 2, role: "las" }], rowCount: 1 };
    if (sql.startsWith("SELECT id FROM branches")) return { rows: [{ id: 2 }], rowCount: 1 };
    writes.push({ sql, params });
    return { rows: [{ id: 2 }], rowCount: 1 };
  });
});
function request(path: string, method = "GET", body?: unknown, token?: string) {
  return fetch(base + path, { method, headers: { Authorization: `Bearer ${token ?? jwt.sign(current, process.env.JWT_SECRET!)}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
it("lets a super admin change a managed role and grant per-account import permission", async () => {
  const response = await request("/staff/2", "PATCH", { role: "las", permissions: { import_collections: true } });
  expect(response.status).toBe(200);
  expect(writes[0].sql).toContain("role = $1, permissions = $2");
  expect(writes[0].params).toEqual(["las", '{"import_collections":true}', 2]);
});
it("signs an account out everywhere when its password is changed", async () => {
  const response = await request("/staff/2", "PATCH", { password: "new-password-123" });
  expect(response.status).toBe(200);
  expect(writes[0].sql).toMatch(/password_hash = \$1, token_version = token_version \+ 1 WHERE id = \$2/);
});
it("creates LAS accounts with selected permissions", async () => {
  const response = await request("/staff", "POST", { username: "specialist", password: "example-password", branchId: 2, role: "las", permissions: { import_collections: true } });
  expect(response.status).toBe(201);
  // username, full name (none given), password hash, role, branch, permissions
  expect(writes[0].params[1]).toBeNull();
  expect(writes[0].params.slice(3)).toEqual(["las", 2, '{"import_collections":true}']);
});
it("saves a full name with the account, and changes or clears it later", async () => {
  expect((await request("/staff", "POST", { username: "mcruz", fullName: "  Maria Cruz ", password: "example-password", branchId: 2 })).status).toBe(201);
  expect(writes[0].params.slice(0, 2)).toEqual(["mcruz", "Maria Cruz"]);
  writes.length = 0;
  expect((await request("/staff/2", "PATCH", { fullName: "Maria D. Cruz" })).status).toBe(200);
  expect(writes[0].sql).toContain("full_name = $1 WHERE id = $2");
  expect(writes[0].params).toEqual(["Maria D. Cruz", 2]);
  writes.length = 0;
  // Blank clears it, so screens fall back to the username.
  expect((await request("/staff/2", "PATCH", { fullName: "" })).status).toBe(200);
  expect(writes[0].params).toEqual([null, 2]);
  expect((await request("/staff/2", "PATCH", { fullName: "x".repeat(121) })).status).toBe(400);
});
it.each(["las", "staff", "branch_admin"] as const)("prevents %s from assigning account roles", async role => {
  current.role = role; current.branchId = 2;
  expect((await request("/staff/2", "PATCH", { role: "branch_admin" })).status).toBe(403);
  expect(writes).toHaveLength(0);
});
it("prevents a branch admin granting import permission during account creation", async () => {
  current.role = "branch_admin"; current.branchId = 2;
  expect((await request("/staff", "POST", { username: "collector", password: "example-password", branchId: 2, role: "staff", permissions: { import_collections: true } })).status).toBe(403);
  expect(writes).toHaveLength(0);
});
it("rejects unknown permissions and super-admin promotion", async () => {
  expect((await request("/staff/2", "PATCH", { permissions: { manage_accounts: true } })).status).toBe(400);
  expect((await request("/staff/2", "PATCH", { role: "super_admin" })).status).toBe(400);
});
it("checks current database permissions even when the token claims super-admin access", async () => {
  const token = jwt.sign(current, process.env.JWT_SECRET!);
  current.role = "las"; current.branchId = 2;
  expect((await request("/permission", "GET", undefined, token)).status).toBe(403);
  current.permissions = { import_collections: true };
  expect((await request("/permission", "GET", undefined, token)).status).toBe(200);
  current.permissions = { import_collections: false };
  expect((await request("/permission", "GET", undefined, token)).status).toBe(403);
});
it("guards collection imports and loan additions independently", async () => {
  current.role = "las"; current.branchId = 2;
  expect((await request("/loans/bulk", "POST", { rows: [] })).status).toBe(403);
  current.permissions = { import_collections: true };
  // Reaching payload validation proves access was granted for import only.
  expect((await request("/loans/bulk", "POST", { rows: [] })).status).toBe(400);
  expect((await request("/loans", "POST", {})).status).toBe(403);
  expect((await request("/loans/9/remarks", "POST", { remark: "note" })).status).toBe(404); // another branch's loan answers like a missing one
  expect((await request("/loans/9/payments", "POST", { amount: 10 })).status).toBe(404);
});

it("does not let an import-enabled LAS modify an existing loan in another branch", async () => {
  current = { id: 1, username: "specialist", role: "las", branchId: 2, permissions: { import_collections: true } };
  const transactionQuery = vi.fn().mockImplementation(async (sql: string) => {
    if (sql.includes("FROM branches")) return { rows: [{ id: 2, code: "BR-2", name: "North" }, { id: 3, code: "BR-3", name: "South" }] };
    if (sql.includes("branch_remark_imports")) return { rows: [] };
    if (sql.includes("INSERT INTO loan_import_runs")) return { rows: [] };
    if (sql.includes("loan_upload_issues")) return { rows: [] };
    if (sql.includes("FROM borrowers")) return { rows: [{ id: 5, branch_id: 3, cif_key: "MC-005" }] };
    if (sql.includes("FROM loans")) return { rows: [{ id: 9, borrower_id: 5, branch_id: 3, cif_key: "MC-005", loan_account_no: "LN-009" }] };
    throw new Error("Unexpected write to another branch");
  });
  mocks.transaction.mockImplementationOnce(handler => handler({ query: transactionQuery }));
  // The checks before the import read through the same fake tables.
  const signIn = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("master_listed_at IS NOT NULL")) return { rows: [] };
    if (/FROM (branches|borrowers|loans)/.test(sql) && !sql.startsWith("SELECT id FROM branches")) return transactionQuery(sql);
    return signIn(sql, params);
  });
  const response = await request("/loans/bulk", "POST", { rows: [{ cifKey: "MC-005", loanAccountNo: "LN-009", branchId: 3 }] });
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.updated).toBe(0);
  expect(result.inserted).toBe(0);
  expect(result.held).toBe(1);
  // The LAS is told the account is elsewhere, but not which branch holds it.
  const messages = result.validation.rows[0].issues.map((issue: { message: string }) => issue.message);
  expect(messages).toContain("Loan account LN-009 belongs to another branch");
  expect(messages.join(" ")).not.toContain("South");
  // Only reads, plus the upload log and its issue list; nothing in branch 3 is changed.
  expect(transactionQuery.mock.calls.every(([sql]) => sql.trim().startsWith("SELECT") || sql.includes("INSERT INTO loan_import_runs") || sql.includes("loan_upload_issues"))).toBe(true);
});
