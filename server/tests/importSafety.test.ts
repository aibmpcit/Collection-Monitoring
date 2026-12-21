import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";

const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), user: { id: 1, role: "super_admin", branchId: null } as JwtUser }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query, withTransaction: mocks.transaction }));
vi.mock("../src/middleware/auth.js", async () => ({
  ...await vi.importActual<typeof import("../src/middleware/auth.js")>("../src/middleware/auth.js"),
  authenticate: (req: { user: JwtUser }, _res: unknown, next: () => void) => { req.user = mocks.user; next(); },
  authorizePermission: () => (_req: unknown, _res: unknown, next: () => void) => next()
}));
import { identifierKey } from "../src/services/identifiers.js";
import { loanRouter } from "../src/routes/loans.js";
import { borrowerRouter } from "../src/routes/borrowers.js";

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/loans", loanRouter);
  app.use("/borrowers", borrowerRouter);
  server = await new Promise<Server>(resolve => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

const BRANCHES = [{ id: 2, code: "BR-2", name: "North" }, { id: 3, code: "BR-3", name: "South" }];
let borrowers: Array<Record<string, unknown>>;
let loans: Array<Record<string, unknown>>;
let writes: Array<{ sql: string; params: unknown[] }>;
let lookups: Array<{ sql: string; params: unknown[] }>;
let remarkLock: Array<Record<string, unknown>>;
let runs: Array<{ sql: string; params: unknown[] }>;
let issueWrites: Array<{ sql: string; params: unknown[] }>;
let collections: Array<Record<string, unknown>>;

beforeEach(() => {
  mocks.user = { id: 1, role: "super_admin", branchId: null } as JwtUser;
  borrowers = [];
  loans = [];
  writes = [];
  lookups = [];
  remarkLock = [];
  runs = [];
  issueWrites = [];
  collections = [];
  const handle = async (sql: string, params: unknown[] = []) => {
    if (sql.trim().startsWith("SELECT")) lookups.push({ sql, params });
    if (sql.includes("FROM branches")) return { rows: BRANCHES, rowCount: BRANCHES.length };
    if (sql.trim().startsWith("SELECT") && sql.includes("branch_remark_imports")) return { rows: remarkLock, rowCount: remarkLock.length };
    if (sql.includes("COUNT(*) AS total")) return { rows: [{ total: loans.filter(loan => loan.status !== "closed").length }], rowCount: 1 };
    if (sql.trim().startsWith("SELECT") && sql.includes("FROM loans") && sql.includes("l.status != 'closed'")) {
      const open = loans.filter(loan => loan.status !== "closed");
      return { rows: open, rowCount: open.length };
    }
    if (sql.trim().startsWith("SELECT") && sql.includes("FROM loans")) return { rows: loans, rowCount: loans.length };
    // Master list of the import branch: only members marked as listed.
    if (sql.includes("master_listed_at IS NOT NULL")) {
      const listed = borrowers.filter(borrower => borrower.master_listed_at && borrower.branch_id === params[0]);
      return { rows: listed, rowCount: listed.length };
    }
    if (sql.trim().startsWith("SELECT") && sql.includes("FROM borrowers")) return { rows: borrowers, rowCount: borrowers.length };
    // Payments not yet compared with an upload, for the loans asked about.
    if (sql.trim().startsWith("SELECT") && sql.includes("FROM collections")) {
      const rows = collections.filter(payment => params.includes(payment.loan_id));
      return { rows, rowCount: rows.length };
    }
    if (sql.includes("loan_upload_issues")) { issueWrites.push({ sql, params }); return { rows: [], rowCount: 1 }; }
    // The upload log is recorded separately from changes to loans and members.
    if (sql.includes("loan_import_runs")) { runs.push({ sql, params }); return { rows: [], rowCount: 1 }; }
    writes.push({ sql, params });
    return { rows: [{ id: 99 }], rowCount: 1 };
  };
  mocks.query.mockReset().mockImplementation(handle);
  mocks.transaction.mockReset().mockImplementation(handler => handler({ query: handle }));
});

const post = (path: string, rows: unknown[], extra: Record<string, unknown> = { branchId: 2 }) => fetch(`${base}${path}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows, ...extra })
});
const loanRow = (overrides: Record<string, unknown> = {}) => ({
  cifKey: "MC-1", loanAccountNo: "LN-1", memberName: "Ana Cruz", loanType: "Salary", dateRelease: "2026-01-01",
  maturityDate: "2026-12-01", loanAmount: 1000, principalDue: 100, penaltyDue: 0, interest: 10, parAge: 0, branchId: 2, ...overrides
});

/** Ana (MC-1) already in Members for branch 2: uploads only attach loans to existing members. */
const anaInMembers = () => { borrowers = [{ id: 5, branch_id: 2, cif_key: "MC-1", member_name: "Ana Cruz", contact_info: "", address: "North" }]; };

describe("identifier matching", () => {
  it("ignores case and leading zeros on all-digit codes only", () => {
    expect(identifierKey("000123")).toBe("123");
    expect(identifierKey(" 0 ")).toBe("0");
    expect(identifierKey("MC-007")).toBe("mc-007");
    expect(identifierKey("00A1")).toBe("00a1");
  });
});

describe("collection import", () => {
  it("matches records saved without leading zeros and repairs them instead of duplicating", async () => {
    borrowers = [{ id: 5, branch_id: 2, cif_key: "123", member_name: "Ana Cruz", contact_info: "9171234567", address: "Poblacion" }];
    loans = [{ id: 9, borrower_id: 5, branch_id: 2, loan_account_no: "12345", cif_key: "123" }];
    const response = await post("/loans/bulk", [loanRow({ cifKey: "000123", loanAccountNo: "0012345", contactInfo: "09171234567", address: "Poblacion" })]);
    const body = await response.json();
    expect(body).toMatchObject({ inserted: 0, updated: 1, skipped: 0 });
    expect(writes.some(write => write.sql.includes("INSERT"))).toBe(false);
    const borrowerUpdate = writes.find(write => write.sql.includes("UPDATE borrowers"))!;
    expect(borrowerUpdate.params.slice(0, 1)).toEqual(["000123"]);
    expect(borrowerUpdate.params[3]).toBe("09171234567");
    const loanUpdate = writes.find(write => write.sql.includes("UPDATE loans"))!;
    expect(loanUpdate.params[1]).toBe("0012345");
  });

  it("counts changed and unchanged loans; every loan in the file is still written", async () => {
    anaInMembers();
    borrowers.push({ id: 6, branch_id: 2, cif_key: "MC-2", member_name: "Ben Reyes", contact_info: "", address: "North" });
    const figures = { loan_type: "Salary", date_release: "2026-01-01", maturity_date: "2026-12-01", loan_amount: "1000.00",
      loan_balance: "0.00", principal_due: "100.00", penalty_due: "0.00", interest: "10.00", other_charges: "0.00", total: "0.00", par_age: 0, status: "active" };
    loans = [
      { id: 9, borrower_id: 5, branch_id: 2, loan_account_no: "LN-1", cif_key: "MC-1", ...figures },
      { id: 10, borrower_id: 6, branch_id: 2, loan_account_no: "LN-2", cif_key: "MC-2", ...figures }
    ];
    const body = await (await post("/loans/bulk", [
      loanRow(),
      loanRow({ cifKey: "MC-2", loanAccountNo: "LN-2", memberName: "Ben Reyes", parAge: 7 })
    ])).json();
    expect(body).toMatchObject({ updated: 2, changed: 1, unchanged: 1 });
    expect(body.changedLoans).toEqual([{ loanAccountNo: "LN-2", memberName: "Ben Reyes", changes: [
      { field: "PAR age", before: 0, after: 7 }, { field: "Status", before: "active", after: "overdue" }
    ] }]);
    expect(writes.filter(write => write.sql.includes("UPDATE loans") && write.sql.includes("par_age"))).toHaveLength(2);
  });

  it("looks up existing records by matching key", async () => {
    borrowers = [{ id: 5, branch_id: 2, cif_key: "123", member_name: "Ana Cruz", contact_info: "", address: "North" }];
    await post("/loans/bulk", [loanRow({ cifKey: "000123", loanAccountNo: "0012345" })]);
    const borrowerLookup = lookups.find(lookup => lookup.sql.includes("FROM borrowers") && lookup.sql.includes("id IN ($1)") && lookup.sql.includes("TRIM(LEADING '0'"))!;
    expect(borrowerLookup.params).toEqual([[], ["123"]]);
    const loanLookup = lookups.find(lookup => lookup.sql.includes("FROM loans l") && lookup.sql.includes("l.id IN ($1)") && lookup.sql.includes("TRIM(LEADING '0'"))!;
    expect(loanLookup.params).toEqual([[], ["12345"]]);
  });

  it("keeps a member's stored contact and address when the file leaves them blank", async () => {
    borrowers = [{ id: 5, branch_id: 2, cif_key: "MC-1", member_name: "Ana", contact_info: "09171234567", address: "Poblacion" }];
    loans = [{ id: 9, borrower_id: 5, branch_id: 2, loan_account_no: "LN-1", cif_key: "MC-1" }];
    const body = await (await post("/loans/bulk", [loanRow({ memberName: "Ana Cruz", contactInfo: "", address: "" })])).json();
    expect(body.updated).toBe(1);
    const borrowerUpdate = writes.find(write => write.sql.includes("UPDATE borrowers"))!;
    expect(borrowerUpdate.params).toEqual(["MC-1", 2, "Ana Cruz", "09171234567", "Poblacion", "Ana Cruz", "09171234567", expect.any(String), 5]);
  });

  it("adds the members a branch's first upload names, marking them as its master list", async () => {
    const body = await (await post("/loans/bulk", [loanRow({ cifKey: "MC-NEW", memberName: "New Member" })])).json();
    expect(body).toMatchObject({ firstUpload: true, membersAdded: 1, inserted: 1, held: 0 });
    const insert = writes.find(write => write.sql.includes("INSERT INTO borrowers"))!;
    expect(insert.sql).toContain("master_listed_at");
    expect(insert.params.slice(0, 3)).toEqual(["MC-NEW", 2, "New Member"]);
  });

  it("holds a loan whose member is not in Members once the branch has loans, and never adds the member", async () => {
    // The branch already has a loan, so this is a weekly update, not its first upload.
    borrowers = [{ id: 6, branch_id: 2, cif_key: "MC-OLD", member_name: "Old Member", contact_info: "", address: "North" }];
    loans = [{ id: 8, borrower_id: 6, branch_id: 2, loan_account_no: "LN-OLD", cif_key: "MC-OLD", status: "active" }];
    const body = await (await post("/loans/bulk", [loanRow({ cifKey: "MC-404" })])).json();
    expect(body.firstUpload).toBe(false);
    expect(body).toMatchObject({ inserted: 0, held: 1 });
    expect(body.validation.rows[0].issues.map((issue: { code: string }) => issue.code)).toContain("MEMBER_NOT_FOUND");
    expect(writes.some(write => write.sql.includes("INSERT INTO borrowers") || write.sql.includes("INSERT INTO loans"))).toBe(false);
  });

  it("holds a new loan whose member is registered in another branch", async () => {
    borrowers = [{ id: 5, branch_id: 3, cif_key: "MC-1", member_name: "Ana", contact_info: "", address: "South" }];
    const body = await (await post("/loans/bulk", [loanRow({ branchId: 2 })])).json();
    expect(body).toMatchObject({ inserted: 0, updated: 0, held: 1 });
    expect(body.validation.rows[0].issues.map((issue: { message: string }) => issue.message)).toContain("Member MC-1 belongs to BR-3 - South");
    expect(writes).toHaveLength(0);
  });

  it("holds an existing loan when the file is imported for a different branch", async () => {
    borrowers = [{ id: 5, branch_id: 3, cif_key: "MC-1", member_name: "Ana", contact_info: "", address: "South" }];
    loans = [{ id: 9, borrower_id: 5, branch_id: 3, loan_account_no: "LN-1", cif_key: "MC-1" }];
    const body = await (await post("/loans/bulk", [loanRow({ branchId: 2 })])).json();
    expect(body.validation.rows[0].issues.map((issue: { message: string }) => issue.message)).toContain("Loan account LN-1 belongs to BR-3 - South");
    expect(writes).toHaveLength(0);
  });

  it("explains when an account number already belongs to a different member", async () => {
    borrowers = [{ id: 6, branch_id: 2, cif_key: "MC-9", member_name: "Ben", contact_info: "", address: "North" }];
    loans = [{ id: 9, borrower_id: 6, branch_id: 2, loan_account_no: "LN-1", cif_key: "MC-9" }];
    const body = await (await post("/loans/bulk", [loanRow()])).json();
    expect(body.held).toBe(1);
    expect(body.validation.rows[0].issues[0].message).toBe("Loan account LN-1 already belongs to member MC-9");
  });
});

describe("member import", () => {
  it("never moves a member from another branch into the importer's branch", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as JwtUser;
    borrowers = [{ id: 5, cif_key: "MC-1", branch_id: 3, contact_info: "0917", address: "South" }];
    const body = await (await post("/borrowers/bulk", [{ cifKey: "MC-1", memberName: "Ana Cruz", contactInfo: "0918", address: "North" }])).json();
    expect(body).toMatchObject({ inserted: 0, updated: 0, skipped: 1 });
    expect(body.skippedRows[0].reason).toBe("Member MC-1 belongs to BR-3 - South; import it under that branch");
    expect(writes).toHaveLength(0);
  });

  it("updates a same-branch member, repairing its code and keeping details the file leaves blank", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as JwtUser;
    borrowers = [{ id: 5, cif_key: "123", branch_id: 2, contact_info: "09171234567", address: "Poblacion" }];
    const body = await (await post("/borrowers/bulk", [{ cifKey: "000123", memberName: "Ana Cruz", contactInfo: "", address: "" }])).json();
    expect(body).toMatchObject({ inserted: 0, updated: 1, skipped: 0 });
    expect(writes[0].sql).toContain("UPDATE borrowers");
    expect(writes[0].params).toEqual(["000123", 2, "Ana Cruz", "09171234567", "Poblacion", "Ana Cruz", "09171234567", expect.any(String), 5]);
  });

  it("inserts members that do not exist yet", async () => {
    const body = await (await post("/borrowers/bulk", [{ cifKey: "MC-2", memberName: "Ben Reyes", contactInfo: "0918", address: "", branchId: 2 }])).json();
    expect(body).toMatchObject({ inserted: 1, updated: 0 });
    expect(writes[0].sql).toContain("INSERT INTO borrowers");
    expect(writes[0].params[4]).toBe("NA");
  });
});

describe("weekly upload rules", () => {
  const branchLoans = () => {
    borrowers = [{ id: 5, branch_id: 2, cif_key: "MC-1", member_name: "Ana", contact_info: "", address: "North" }];
    loans = [
      { id: 1, borrower_id: 5, branch_id: 2, loan_account_no: "LN-1", cif_key: "MC-1", status: "active", member_name: "Ana" },
      { id: 2, borrower_id: 5, branch_id: 2, loan_account_no: "LN-2", cif_key: "MC-1", status: "overdue", member_name: "Ana" },
      { id: 3, borrower_id: 5, branch_id: 2, loan_account_no: "LN-3", cif_key: "MC-1", status: "closed", member_name: "Ana" }
    ];
  };

  it("requires a super admin to choose the file's branch", async () => {
    const response = await post("/loans/bulk", [loanRow()], {});
    expect(response.status).toBe(400);
    expect((await response.json()).message).toBe("Choose the branch this file belongs to");
  });

  it("moves loans missing from the updated list to Settled Accounts by default", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow()])).json();
    expect(body).toMatchObject({ closeMissing: true, updated: 1, closed: 1, notInFile: 1, closedLoans: [{ loanAccountNo: "LN-2" }] });
    const settle = writes.find(write => write.sql.includes("SET status = 'closed'"))!;
    expect(settle.sql).toContain("closed_reason = 'not_in_import'");
    expect(settle.params).toEqual([[2]]);
  });

  it("keeps missing loans open when the uploader opts out (partial file)", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow()], { branchId: 2, closeMissing: false })).json();
    expect(body).toMatchObject({ closeMissing: false, closed: 0, notInFile: 1 });
    expect(writes.some(write => write.sql.includes("SET status = 'closed'"))).toBe(false);
  });

  it("closes open loans missing from the branch's file when asked, and logs the upload", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow()], { branchId: 2, fileName: "altavas-oct15.xlsx", rowsInFile: 3, closeMissing: true })).json();
    expect(body).toMatchObject({ preview: false, updated: 1, closed: 1, notInFile: 1, openBefore: 2, closedLoans: [{ loanAccountNo: "LN-2", memberName: "Ana" }] });
    const close = writes.find(write => write.sql.includes("SET status = 'closed'"))!;
    expect(close.sql).toContain("closed_reason = 'not_in_import'");
    expect(close.params).toEqual([[2]]);
    expect(runs).toHaveLength(1);
    // …, inserted 0, updated 1, changed 1 (no stored snapshot in this mock), reopened 0, closed 1, skipped 0, remarks 0
    expect(runs[0].params).toEqual([2, 1, "altavas-oct15.xlsx", 3, 0, 1, 1, 0, 1, 0, 0]);
  });

  it("never closes a loan that is in the file, even when its row was held", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow(), loanRow({ loanAccountNo: "LN-2", loanType: "" })], { branchId: 2, closeMissing: true })).json();
    expect(body).toMatchObject({ updated: 1, held: 1, closed: 0 });
    expect(writes.some(write => write.sql.includes("SET status = 'closed'"))).toBe(false);
  });

  it("closes nothing when no row could be saved", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow({ cifKey: "" , loanAccountNo: "" })], { branchId: 2, closeMissing: true })).json();
    expect(body).toMatchObject({ inserted: 0, updated: 0, closed: 0 });
    expect(writes.some(write => write.sql.includes("SET status = 'closed'"))).toBe(false);
  });

  it("previews the result without keeping it", async () => {
    branchLoans();
    let rolledBack = false;
    mocks.transaction.mockImplementationOnce(async handler => {
      const handle = mocks.query.getMockImplementation()!;
      try { return await handler({ query: handle }); } catch (error) { rolledBack = true; throw error; }
    });
    const body = await (await post("/loans/bulk", [loanRow()], { branchId: 2, preview: true, closeMissing: true })).json();
    expect(body).toMatchObject({ preview: true, updated: 1, closed: 1 });
    expect(rolledBack).toBe(true);
    expect(runs).toHaveLength(0);
  });

  it("counts loans that come back after being closed", async () => {
    branchLoans();
    const body = await (await post("/loans/bulk", [loanRow(), loanRow({ loanAccountNo: "LN-3", parAge: 5 })])).json();
    expect(body).toMatchObject({ updated: 2, reopened: 1 });
    // Reopened loans leave Settled Accounts.
    const reopen = writes.find(write => write.sql.includes("UPDATE loans") && write.params.at(-1) === 3)!;
    expect(reopen.sql).toContain("closed_reason = IF($18 = 'closed', closed_reason, NULL)");
  });

  it("reports the spreadsheet row and a plain reason for held rows, and stores them as upload issues", async () => {
    const body = await (await post("/loans/bulk", [loanRow({ row: 7, loanType: "" })])).json();
    expect(body.validation.rows[0]).toMatchObject({ row: 7, level: "error" });
    expect(body.validation.rows[0].issues).toContainEqual({ code: "MISSING_PRODUCT", level: "error", message: "Loan product is blank" });
    const insert = issueWrites.find(write => write.sql.startsWith("INSERT INTO loan_upload_issues"))!;
    expect(insert.params.slice(0, 5)).toEqual([2, null, null, 1, 7]);
    // Issues still open from the branch's earlier upload are replaced by this one's.
    expect(issueWrites[0].sql).toContain("status = 'superseded'");
  });

  it("lists a loan whose balance didn't go down after payments were collected, and still updates it", async () => {
    branchLoans();
    loans[0].loan_balance = 5000;
    collections = [
      { id: 40, loan_id: 1, amount: 1000, payment_status: "partially_paid", collected_on: "2026-12-10" },
      { id: 41, loan_id: 2, amount: 500, payment_status: "settled", collected_on: "2026-12-11" }
    ];
    loans[1].loan_balance = 500;
    const body = await (await post("/loans/bulk", [
      loanRow({ row: 4, loanBalance: 5000 }),
      loanRow({ row: 5, loanAccountNo: "LN-2", loanBalance: 0 })
    ], { branchId: 2, asOf: "2026-12-14" })).json();
    expect(body).toMatchObject({ updated: 2, held: 0, collectionConflicts: 1 });
    // Only payments up to the report date are compared.
    const lookup = lookups.find(item => item.sql.includes("FROM collections"))!;
    expect(lookup.sql).toContain("upload_checked_at IS NULL");
    expect(lookup.params).toContain("2026-12-14");
    const insert = issueWrites.find(write => write.sql.startsWith("INSERT INTO loan_upload_issues"))!;
    expect(insert.params).toEqual(expect.arrayContaining([4, "LN-1", "conflict", "COLLECTION_BALANCE_UNCHANGED"]));
    expect(String(insert.params[11])).toContain("₱1,000.00 collected since the last upload (1 payment), but the balance did not go down");
    // The compared payments are marked, so next week's upload doesn't list them again.
    const marked = writes.find(write => write.sql.startsWith("UPDATE collections SET upload_checked_at"))!;
    expect(marked.params).toEqual([40, 41]);
    // A newer upload leaves collection conflicts open.
    expect(issueWrites[0].sql).toContain("codes NOT LIKE 'COLLECTION%'");
  });

  it("counts collection conflicts on a check but marks no payment", async () => {
    branchLoans();
    loans[0].loan_balance = 5000;
    collections = [{ id: 40, loan_id: 1, amount: 1000, payment_status: "settled", collected_on: "2026-12-10" }];
    const body = await (await post("/loans/bulk", [loanRow({ loanBalance: 4000 })], { branchId: 2, preview: true })).json();
    expect(body.collectionConflicts).toBe(1);
    expect(writes.some(write => write.sql.startsWith("UPDATE collections"))).toBe(false);
    expect(issueWrites).toHaveLength(0);
  });

  it("stores nothing in Upload issues when only previewing", async () => {
    await post("/loans/bulk", [loanRow({ loanType: "" })], { branchId: 2, preview: true });
    expect(issueWrites).toHaveLength(0);
  });
});

describe("first-import remarks (REMARK_IMPORT_ONCE=true)", () => {
  beforeEach(() => { process.env.REMARK_IMPORT_ONCE = "true"; anaInMembers(); });
  afterAll(() => { delete process.env.REMARK_IMPORT_ONCE; });
  const withRemarks = (overrides: Record<string, unknown> = {}) => loanRow({
    remarks: [{ category: "personal_visit", description: "Visited member" }, { category: "not_a_category", description: "x" }],
    ...overrides
  });

  it("imports remarks on a super admin's first import for the branch, then locks it", async () => {
    const body = await (await post("/loans/bulk", [withRemarks()])).json();
    expect(body).toMatchObject({ inserted: 1, remarksImported: 1, remarksInFile: 1, remarksNote: "" });
    const remark = writes.find(write => write.sql.includes("INSERT INTO loan_remarks"))!;
    expect(remark.params).toEqual([99, "Visited member", "personal_visit", 1]);
    const lock = writes.find(write => write.sql.includes("INSERT INTO branch_remark_imports"))!;
    expect(lock.params).toEqual([2, 1, 1]);
  });

  it("ignores remark columns once the branch's remarks were imported", async () => {
    remarkLock = [{ imported_at: "2026-10-01 08:00:00", username: "admin" }];
    const body = await (await post("/loans/bulk", [withRemarks()])).json();
    expect(body).toMatchObject({ inserted: 1, remarksImported: 0, remarksInFile: 1 });
    expect(body.remarksNote).toBe("Actions taken for this branch were already imported on 2026-10-01 by admin; action taken columns were ignored.");
    expect(writes.some(write => write.sql.includes("loan_remarks") || write.sql.includes("branch_remark_imports"))).toBe(false);
  });

  it("never imports remarks for branch admins", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as JwtUser;
    const body = await (await post("/loans/bulk", [withRemarks()], {})).json();
    expect(body).toMatchObject({ remarksImported: 0, remarksInFile: 1 });
    expect(body.remarksNote).toBe("Only a super admin can import actions taken, on a branch's first import; action taken columns were ignored.");
    expect(writes.some(write => write.sql.includes("loan_remarks"))).toBe(false);
  });
});

describe("upload history", () => {
  it("lists a branch admin's own branch uploads", async () => {
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as JwtUser;
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 1, branch_id: 2, branch_code: "BR-2", branch_name: "North", uploaded_at: "2026-10-15 07:00:00", username: "mgr", file_name: "oct15.xlsx", rows_in_file: 10, inserted: 1, updated: 8, changed: 3, reopened: 0, closed: 2, skipped: 1, remarks_imported: 0 },
      { id: 0, branch_id: 2, uploaded_at: "2026-10-08 07:00:00", rows_in_file: 9, inserted: 0, updated: 9, changed: null }] });
    const body = await (await fetch(`${base}/loans/imports?branchId=9`)).json();
    expect(body[0]).toMatchObject({ branch: "BR-2 - North", uploadedBy: "mgr", fileName: "oct15.xlsx", updated: 8, changed: 3, closed: 2 });
    // Uploads from before changes were counted say so (null), not "0 changed".
    expect(body[1].changed).toBeNull();
    const [sql, params] = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("WHERE r.branch_id = $1");
    expect(params).toEqual([2]);
  });
});

describe("testing phase: remarks on every import", () => {
  const withRemarks = () => loanRow({ remarks: [{ category: "personal_visit", description: "Visited member" }, { category: "demand_letter", description: "Sent letter" }] });

  it("imports remarks for any importer without locking the branch", async () => {
    anaInMembers();
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as JwtUser;
    const body = await (await post("/loans/bulk", [withRemarks()], {})).json();
    expect(body).toMatchObject({ remarksImported: 2, remarksDuplicate: 0, remarksNote: "" });
    expect(lookups.some(lookup => lookup.sql.includes("branch_remark_imports"))).toBe(false);
    expect(writes.some(write => write.sql.includes("branch_remark_imports"))).toBe(false);
  });

  it("skips remarks the loan already has, so re-importing a file adds nothing twice", async () => {
    borrowers = [{ id: 5, branch_id: 2, cif_key: "MC-1", member_name: "Ana Cruz", contact_info: "", address: "North" }];
    loans = [{ id: 9, borrower_id: 5, branch_id: 2, loan_account_no: "LN-1", cif_key: "MC-1", status: "active" }];
    const handle = mocks.query.getMockImplementation()!;
    const withStored = async (sql: string, params: unknown[] = []) => sql.includes("SELECT remark_category, remark_text FROM loan_remarks")
      ? { rows: [{ remark_category: "personal_visit", remark_text: "Visited member " }], rowCount: 1 }
      : handle(sql, params);
    mocks.transaction.mockImplementationOnce(handler => handler({ query: withStored }));
    const body = await (await post("/loans/bulk", [withRemarks()])).json();
    expect(body).toMatchObject({ updated: 1, remarksImported: 1, remarksDuplicate: 1 });
    expect(body.remarksNote).toBe("1 action(s) taken were already in the system and were skipped.");
    const inserted = writes.filter(write => write.sql.includes("INSERT INTO loan_remarks"));
    expect(inserted.map(write => write.params[2])).toEqual(["demand_letter"]);
  });
});

describe("uploads checked against the master list", () => {
  const listed = (overrides: Record<string, unknown> = {}) => ({
    id: 5, branch_id: 2, cif_key: "MC-1", member_name: "Ana Cruz", contact_info: "", address: "North",
    member_status: "active", master_listed_at: "2026-12-01 08:00:00", ...overrides
  });

  it("keeps the master list's spelling of the name and never adds members", async () => {
    borrowers = [listed()];
    const body = await (await post("/loans/bulk", [loanRow({ memberName: "CRUZ, ANA" })])).json();
    expect(body).toMatchObject({ inserted: 1, held: 0 });
    expect(writes.some(write => write.sql.includes("INSERT INTO borrowers"))).toBe(false);
    // The member already has the master list's name, so it is not rewritten with the file's spelling.
    expect(writes.some(write => write.params.includes("CRUZ, ANA"))).toBe(false);
  });

  it("holds a member missing from the master list and a name that disagrees with it", async () => {
    borrowers = [listed()];
    const body = await (await post("/loans/bulk", [
      loanRow({ row: 2, cifKey: "MC-404", loanAccountNo: "LN-404" }),
      loanRow({ row: 3, memberName: "Ana Santos" })
    ])).json();
    expect(body).toMatchObject({ inserted: 0, held: 2, validation: { masterListActive: true, ready: 0, errors: 1, conflicts: 1 } });
    expect(writes.filter(write => /INSERT INTO (loans|borrowers)/.test(write.sql))).toHaveLength(0);
    const insert = issueWrites.find(write => write.sql.startsWith("INSERT INTO loan_upload_issues"))!;
    // Two rows of 13 values each: row numbers 2 and 3, levels error and conflict.
    expect([insert.params[4], insert.params[9], insert.params[17], insert.params[22]]).toEqual([2, "error", 3, "conflict"]);
  });

  it("refuses the whole file when most of its members belong to another branch", async () => {
    borrowers = Array.from({ length: 5 }, (_, index) => listed({ id: 10 + index, cif_key: `MC-${index}`, branch_id: 3 }));
    const rows = Array.from({ length: 5 }, (_, index) => loanRow({ cifKey: `MC-${index}`, loanAccountNo: `LN-${index}` }));
    const response = await post("/loans/bulk", rows);
    expect(response.status).toBe(400);
    expect((await response.json()).message).toMatch(/belong to another branch/);
    expect(writes).toHaveLength(0);
  });
});
