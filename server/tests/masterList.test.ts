import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";

const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), user: { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query, withTransaction: mocks.transaction }));
vi.mock("../src/middleware/auth.js", async () => ({
  ...await vi.importActual<typeof import("../src/middleware/auth.js")>("../src/middleware/auth.js"),
  authenticate: (req: { user: JwtUser }, _res: unknown, next: () => void) => { req.user = mocks.user; next(); }
}));
import { masterListRouter } from "../src/routes/masterList.js";
import { uploadIssueRouter } from "../src/routes/uploadIssues.js";

const BRANCHES = [{ id: 2, code: "BR-2", name: "North" }, { id: 3, code: "BR-3", name: "South" }];
let borrowers: Array<Record<string, unknown>>;
let issues: Array<Record<string, unknown>>;
let writes: Array<{ sql: string; params: unknown[] }>;
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/master-list", masterListRouter);
  app.use("/upload-issues", uploadIssueRouter);
  server = await new Promise<Server>(resolve => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

beforeEach(() => {
  mocks.user = { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser;
  borrowers = [];
  issues = [];
  writes = [];
  const handle = async (sql: string, params: unknown[] = []) => {
    const text = sql.trim();
    if (text.includes("FROM branches")) return { rows: BRANCHES, rowCount: 2 };
    if (text.startsWith("SELECT") && text.includes("FROM loan_upload_issues i") && text.includes("WHERE i.id = $1")) {
      const found = issues.filter(issue => issue.id === params[0] && (params[1] === undefined || issue.branch_id === params[1]));
      return { rows: found, rowCount: found.length };
    }
    if (text.startsWith("SELECT COUNT(*) AS total FROM loan_upload_issues")) return { rows: [{ total: issues.length }], rowCount: 1 };
    if (text.startsWith("SELECT i.level, COUNT(*)")) return { rows: [{ level: "conflict", total: issues.length }], rowCount: 1 };
    if (text.startsWith("SELECT") && text.includes("FROM loan_upload_issues")) return { rows: issues, rowCount: issues.length };
    if (text.includes("master_listed_at IS NOT NULL") && text.includes("branch_id = $1") && !text.includes("GROUP BY")) {
      const listed = borrowers.filter(member => member.master_listed_at && member.branch_id === params[0]);
      return { rows: listed, rowCount: listed.length };
    }
    if (text.includes("master_listed_at IS NOT NULL") && text.includes("LIMIT 1")) {
      const listed = borrowers.filter(member => member.master_listed_at);
      return { rows: listed, rowCount: listed.length };
    }
    if (text.startsWith("SELECT") && text.includes("FROM borrowers")) return { rows: borrowers, rowCount: borrowers.length };
    if (text.startsWith("SELECT") && text.includes("FROM loans")) return { rows: [], rowCount: 0 };
    if (text.includes("branch_remark_imports") && text.startsWith("SELECT")) return { rows: [], rowCount: 0 };
    if (text.includes("COUNT(*) AS total")) return { rows: [{ total: 0 }], rowCount: 1 };
    if (text.startsWith("UPDATE loan_upload_issues")) {
      const issue = issues.find(item => item.id === params.at(-1));
      if (issue && text.includes("status = 'resolved'")) Object.assign(issue, { status: "resolved", note: params[0] });
      else if (issue && text.startsWith("UPDATE loan_upload_issues SET status = $1")) Object.assign(issue, { status: params[0], note: params[1] });
      else if (issue) Object.assign(issue, { level: params[0], codes: params[1], message: params[2] });
    }
    writes.push({ sql: text, params });
    return { rows: [{ id: 77 }], rowCount: 1 };
  };
  mocks.query.mockReset().mockImplementation(handle);
  mocks.transaction.mockReset().mockImplementation(handler => handler({ query: handle }));
});

const send = (path: string, method: string, body: unknown) => fetch(`${base}${path}`, {
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body)
});

describe("master list upload", () => {
  it("previews additions, renames, moves and status changes without saving", async () => {
    borrowers = [
      { id: 5, cif_key: "123", member_name: "Ana Cruz", branch_id: 2, member_status: null, master_listed_at: null },
      { id: 6, cif_key: "MC-2", member_name: "Ben Reyes", branch_id: 2, member_status: "active", master_listed_at: null },
      { id: 7, cif_key: "MC-3", member_name: "Cora Lim", branch_id: 2, member_status: "active", master_listed_at: null }
    ];
    const body = await (await send("/master-list", "POST", { preview: true, rows: [
      { row: 2, cifKey: "000123", memberName: "CRUZ, ANA", branch: "BR-2", status: "" },
      { row: 3, cifKey: "MC-2", memberName: "Benito Reyes", branch: "South", status: "Resigned" },
      { row: 4, cifKey: "MC-9", memberName: "Dan Uy", branch: "br-2 - north", status: "active" }
    ] })).json();
    expect(body).toMatchObject({ preview: true, valid: 3, inserted: 1, renamed: 1, moved: 1, statusChanged: 1, unchanged: 1, errorCount: 0 });
    expect(body.changes).toEqual(expect.arrayContaining([
      { row: 3, cifKey: "MC-2", kind: "renamed", from: "Ben Reyes", to: "Benito Reyes" },
      { row: 3, cifKey: "MC-2", kind: "moved", from: "BR-2 - North", to: "BR-3 - South" }
    ]));
    // MC-3 is in branch 2 but not in the list: counted, not changed.
    expect(body.notInList).toEqual([{ branchId: 2, branch: "BR-2 - North", count: 1, examples: ["MC-3"] }]);
    expect(writes).toHaveLength(0);
  });

  it("lists rows with a blank code or name, an unknown branch, a bad status or a repeated code", async () => {
    const body = await (await send("/master-list", "POST", { preview: true, rows: [
      { row: 2, cifKey: "", memberName: "", branch: "Nowhere", status: "gone" },
      { row: 3, cifKey: "MC-1", memberName: "Ana", branch: "BR-2" },
      { row: 4, cifKey: "mc-1", memberName: "Ana Reyes", branch: "BR-2" }
    ] })).json();
    expect(body.errorCount).toBe(3);
    expect(body.errors[0].reason).toBe('CIF key is blank; Member name is blank; Branch "Nowhere" does not match any branch code or name; Status "gone" is not one of: active, inactive, resigned, deceased');
    expect(body.errors[1].reason).toBe("CIF key MC-1 is also in row 4 with a different name, branch or status");
    expect(body.errors[2].reason).toBe("CIF key mc-1 is also in row 3 with a different name, branch or status");
  });

  it("reads a savings export: numeric branch, one member per CIF and the latest activity date", async () => {
    const body = await (await send("/master-list", "POST", { preview: true, rows: [
      { row: 2, cifKey: "000123", memberName: "CRUZ, ANA", branch: "002", lastActivity: "2026-10-01" },
      { row: 3, cifKey: "000123", memberName: "Cruz, Ana", branch: "2", lastActivity: "2026-11-30" },
      { row: 4, cifKey: "000124", memberName: "Uy, Dan", branch: "003", lastActivity: "" },
      { row: 5, cifKey: "000125", memberName: "Lim, Cora", branch: "002", lastActivity: "30 Nov" }
    ] })).json();
    expect(body).toMatchObject({ rowsInFile: 4, valid: 2, duplicatesMerged: 1, inserted: 2, errorCount: 1 });
    expect(body.errors[0]).toMatchObject({ row: 5, reason: 'Last activity "30 Nov" is not a date' });

    await send("/master-list", "POST", { rows: [
      { cifKey: "000123", memberName: "CRUZ, ANA", branch: "002", lastActivity: "2026-10-01" },
      { cifKey: "000123", memberName: "Cruz, Ana", branch: "002", lastActivity: "2026-11-30" }
    ] });
    const insert = writes.find(write => write.sql.startsWith("INSERT INTO borrowers"))!;
    expect(insert.params).toEqual(["000123", 2, "CRUZ, ANA", "na+000123@example.com", "active", "2026-11-30"]);
  });

  it("saves listed members with their status and the time they were listed", async () => {
    borrowers = [{ id: 5, cif_key: "123", member_name: "Ana Cruz", branch_id: 2, member_status: null, master_listed_at: null }];
    const body = await (await send("/master-list", "POST", { rows: [
      { cifKey: "000123", memberName: "Ana Cruz", branch: "BR-2", status: "active" },
      { cifKey: "MC-9", memberName: "Dan Uy", branch: "BR-2", status: "inactive" }
    ] })).json();
    expect(body).toMatchObject({ preview: false, inserted: 1, unchanged: 1 });
    const update = writes.find(write => write.sql.startsWith("UPDATE borrowers"))!;
    expect(update.sql).toContain("master_listed_at = NOW()");
    expect(update.sql).toContain("last_activity_date = COALESCE($5, last_activity_date)");
    expect(update.params).toEqual(["000123", "Ana Cruz", 2, "active", null, 5]);
    const insert = writes.find(write => write.sql.startsWith("INSERT INTO borrowers"))!;
    expect(insert.params).toEqual(["MC-9", 2, "Dan Uy", "na+mc9@example.com", "inactive", null]);
  });

  it("is for super admins only", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as unknown as JwtUser;
    expect((await send("/master-list", "POST", { rows: [{ cifKey: "MC-1", memberName: "Ana", branch: "BR-2" }] })).status).toBe(403);
  });
});

describe("upload issues", () => {
  const issue = (overrides: Record<string, unknown> = {}) => ({
    id: 11, branch_id: 2, branch_code: "BR-2", branch_name: "North", file_name: "north.xlsx", uploaded_at: "2026-12-15T09:00:00",
    uploaded_by_name: "admin", file_row: 7, loan_account_no: "LN-1", cif_key: "MC-1", member_name: "Ana Santos", master_name: "Ana Cruz",
    level: "conflict", codes: "NAME_MISMATCH", message: 'Name "Ana Santos" does not match the master list ("Ana Cruz")', status: "open",
    note: null, resolved_by_name: null, resolved_at: null,
    row_data: JSON.stringify({ cifKey: "MC-1", loanAccountNo: "LN-1", memberName: "Ana Santos", loanType: "Salary", dateRelease: "2026-01-01",
      maturityDate: "2027-12-01", loanAmount: 1000, principalDue: 100, interest: 10, parAge: 5 }),
    ...overrides
  });

  it("lists a branch admin's own branch issues with open counts", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as unknown as JwtUser;
    issues = [issue()];
    const response = await fetch(`${base}/upload-issues?level=conflict`);
    const body = await response.json();
    expect(body).toMatchObject({ total: 1, open: { errors: 0, conflicts: 1 } });
    expect(body.items[0]).toMatchObject({ row: 7, codes: ["NAME_MISMATCH"], branch: "BR-2 - North" });
    const list = mocks.query.mock.calls.find(([sql]) => String(sql).includes("LIMIT 25"))!;
    expect(list[1]).toEqual([2, "open", "conflict"]);
  });

  it("hides another branch's issue from a branch admin", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 3 } as unknown as JwtUser;
    issues = [issue()];
    expect((await send("/upload-issues/11", "PATCH", { status: "ignored" })).status).toBe(404);
  });

  it("ignores an issue with a reason", async () => {
    issues = [issue()];
    const body = await (await send("/upload-issues/11", "PATCH", { status: "ignored", note: "Loan transferred" })).json();
    expect(body).toMatchObject({ status: "ignored", note: "Loan transferred" });
  });

  it("imports a name conflict with the master list's name and resolves it", async () => {
    issues = [issue()];
    borrowers = [{ id: 5, cif_key: "MC-1", member_name: "Ana Cruz", branch_id: 2, member_status: "active", master_listed_at: "2026-12-01", contact_info: "", address: "North" }];
    const response = await send("/upload-issues/11/retry", "POST", { useMasterName: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ inserted: 1, issue: { status: "resolved", note: "Imported with the master list name" } });
    // One row on its own: nothing else is closed and no upload is logged.
    expect(writes.some(write => write.sql.includes("SET status = 'closed'") || write.sql.includes("loan_import_runs"))).toBe(false);
  });

  it("marks a collection conflict checked with a note, and can reopen it", async () => {
    issues = [issue({ codes: "COLLECTION_BALANCE_UNCHANGED", master_name: null, row_data: JSON.stringify({ kind: "collection", loanId: 1 }) })];
    const checked = await (await send("/upload-issues/11", "PATCH", { status: "resolved", note: "Payment posted on Monday" })).json();
    expect(checked).toMatchObject({ status: "resolved", note: "Payment posted on Monday" });
    expect((await (await send("/upload-issues/11", "PATCH", { status: "open" })).json()).status).toBe("open");
    // The loan was already updated by the upload: there is no row to import again.
    const retry = await send("/upload-issues/11/retry", "POST", {});
    expect(retry.status).toBe(409);
    expect((await retry.json()).message).toBe("This loan was already updated; mark the conflict checked instead");
  });

  it("never marks a held row checked without importing it", async () => {
    issues = [issue()];
    const response = await send("/upload-issues/11", "PATCH", { status: "resolved" });
    expect(response.status).toBe(409);
    expect(issues[0].status).toBe("open");
  });

  it("keeps the issue open with the latest reason when the row still fails", async () => {
    issues = [issue()];
    borrowers = [{ id: 5, cif_key: "MC-1", member_name: "Ana Cruz", branch_id: 2, member_status: "active", master_listed_at: "2026-12-01" }];
    const response = await send("/upload-issues/11/retry", "POST", {});
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.message).toBe('Name "Ana Santos" does not match the master list ("Ana Cruz")');
    expect(body.issue.status).toBe("open");
  });
});
