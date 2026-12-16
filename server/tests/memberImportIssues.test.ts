import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtUser } from "../src/types/models.js";
import { cleanMemberName } from "../src/services/memberNames.js";

const mocks = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), user: { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser }));
vi.mock("../src/config/db.js", () => ({ query: mocks.query, withTransaction: mocks.transaction }));
vi.mock("../src/middleware/auth.js", async () => ({
  ...await vi.importActual<typeof import("../src/middleware/auth.js")>("../src/middleware/auth.js"),
  authenticate: (req: { user: JwtUser }, _res: unknown, next: () => void) => { req.user = mocks.user; next(); }
}));
import { masterListRouter } from "../src/routes/masterList.js";

const BRANCHES = [{ id: 2, code: "002", name: "Culasi Branch" }, { id: 3, code: "BR-3", name: "South" }];
let issues: Array<Record<string, unknown>>;
let writes: Array<{ sql: string; params: unknown[] }>;
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/master-list", masterListRouter);
  server = await new Promise<Server>(resolve => { const listening = app.listen(0, "127.0.0.1", () => resolve(listening)); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

beforeEach(() => {
  mocks.user = { id: 1, role: "super_admin", branchId: null } as unknown as JwtUser;
  issues = [];
  writes = [];
  const handle = async (sql: string, params: unknown[] = []) => {
    const text = sql.trim().replace(/\s+/g, " ");
    if (text.includes("FROM branches")) return { rows: BRANCHES, rowCount: BRANCHES.length };
    if (text.startsWith("SELECT") && text.includes("FROM member_import_issues") && text.includes("WHERE i.id = $1")) {
      const found = issues.filter(issue => issue.id === params[0] && issue.status === "open");
      return { rows: found, rowCount: found.length };
    }
    if (text.startsWith("SELECT") && text.includes("FROM member_import_issues")) {
      const open = issues.filter(issue => issue.status === "open");
      return { rows: open, rowCount: open.length };
    }
    if (text.startsWith("SELECT") && text.includes("FROM borrowers")) return { rows: [], rowCount: 0 };
    writes.push({ sql: text, params });
    return { rows: [], rowCount: 1 };
  };
  mocks.query.mockReset().mockImplementation(handle);
  mocks.transaction.mockReset().mockImplementation(handler => handler({ query: handle }));
});

const send = (path: string, method: string, body?: unknown) => fetch(`${base}${path}`, {
  method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
});

const issue = (overrides: Record<string, unknown>) => ({
  id: 1, file_row: 13, kind: "duplicate", cif_key: "002C1", member_name: "CRUZ, JUAN", branch_text: "002", branch_id: 2,
  member_status: "active", last_activity: "2026-09-30", reason: "CIF key 002C1 is also in row 14 with a different name", status: "open", ...overrides
});

describe("member names", () => {
  it("drops the stray commas the savings report leaves when a name part is blank", () => {
    expect(cleanMemberName(", ADANZA JHOSERY")).toBe("ADANZA JHOSERY");
    expect(cleanMemberName("CRUZ, JUAN,")).toBe("CRUZ, JUAN");
    expect(cleanMemberName("CRUZ , , JUAN")).toBe("CRUZ, JUAN");
    expect(cleanMemberName("  CRUZ ,JUAN  M. ")).toBe("CRUZ, JUAN M.");
    expect(cleanMemberName(" , ")).toBe("");
  });
});

describe("master list import issues", () => {
  it("saves cleaned names, and keeps rows that could not be saved as import issues", async () => {
    const response = await send("/master-list", "POST", { fileName: "culasi.xlsx", rows: [
      { row: 12, cifKey: "002C9", memberName: ", ADANZA JHOSERY", branch: "002" },
      { row: 13, cifKey: "002C1", memberName: "CRUZ, JUAN", branch: "002", lastActivity: "2026-09-30" },
      { row: 14, cifKey: "002C1", memberName: "LIM, FE", branch: "002" },
      { row: 15, cifKey: "", memberName: "NO CODE", branch: "002" }
    ] });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ valid: 1, errorCount: 3, issuesSaved: 3 });
    const insert = writes.find(write => write.sql.startsWith("INSERT INTO borrowers"))!;
    expect(insert.params).toContain("ADANZA JHOSERY");
    // Open issues of the listed branch from an older file are replaced by this file's.
    const replaced = writes.findIndex(write => write.sql.startsWith("UPDATE member_import_issues SET status = 'replaced'"));
    const saved = writes.findIndex(write => write.sql.startsWith("INSERT INTO member_import_issues"));
    expect(replaced).toBeGreaterThanOrEqual(0);
    expect(saved).toBeGreaterThan(replaced);
    const params = writes[saved].params;
    // file_name, uploaded_by, file_row, kind, cif_key, member_name, branch_text, branch_id, member_status, last_activity, reason
    expect(params.slice(0, 11)).toEqual(["culasi.xlsx", 1, 13, "duplicate", "002C1", "CRUZ, JUAN", "002", 2, "active", "2026-09-30", expect.stringContaining("also in row 14")]);
    expect(params.slice(22, 33)).toEqual(["culasi.xlsx", 1, 15, "invalid", "", "NO CODE", "002", 2, "active", null, "CIF key is blank"]);
  });

  it("saves nothing as issues when only checking the file", async () => {
    await send("/master-list", "POST", { preview: true, rows: [{ row: 15, cifKey: "", memberName: "NO CODE", branch: "002" }] });
    expect(writes.some(write => write.sql.includes("member_import_issues"))).toBe(false);
  });

  it("lists open issues for super admins only", async () => {
    issues = [issue({ id: 1 }), issue({ id: 2, file_row: 14, member_name: "LIM, FE" }), issue({ id: 3, status: "resolved" })];
    const body = await (await send("/master-list/issues", "GET")).json();
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([1, 2]);
    expect(body.items[0]).toMatchObject({ row: 13, kind: "duplicate", cifKey: "002C1", memberName: "CRUZ, JUAN", branchId: 2, branch: "002 - Culasi Branch" });
    mocks.user = { id: 4, role: "branch_admin", branchId: 2 } as unknown as JwtUser;
    expect((await send("/master-list/issues", "GET")).status).toBe(403);
  });

  it("uses the chosen row for a duplicate CIF key and closes the code's other rows", async () => {
    issues = [issue({ id: 1 }), issue({ id: 2, file_row: 14, member_name: "LIM, FE" })];
    const response = await send("/master-list/issues/2/resolve", "POST", {});
    expect(response.status).toBe(200);
    const insert = writes.find(write => write.sql.startsWith("INSERT INTO borrowers"))!;
    expect(insert.params.slice(0, 3)).toEqual(["002C1", 2, "LIM, FE"]);
    const done = writes.find(write => write.sql.startsWith("UPDATE member_import_issues SET status = 'resolved'") && write.sql.includes("WHERE id = $3"))!;
    expect(done.params).toEqual(["Saved as a member", 1, 2]);
    const others = writes.find(write => write.sql.includes("status = 'open'") && write.sql.includes("id <> $3"))!;
    expect(others.params).toEqual(["Another row of this CIF key was used", 1, 2, "002c1"]);
  });

  it("saves a fixed row, and refuses one that still has a problem", async () => {
    issues = [issue({ id: 5, kind: "invalid", cif_key: "", member_name: "NO CODE", reason: "CIF key is blank" })];
    const bad = await send("/master-list/issues/5/resolve", "POST", { cifKey: "", memberName: "NO CODE" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toBe("CIF key is blank");
    const ok = await send("/master-list/issues/5/resolve", "POST", { cifKey: "002C77", memberName: " , NO CODE", branchId: 3 });
    expect(ok.status).toBe(200);
    const insert = writes.find(write => write.sql.startsWith("INSERT INTO borrowers"))!;
    expect(insert.params.slice(0, 3)).toEqual(["002C77", 3, "NO CODE"]);
  });

  it("ignores an issue, and answers 404 for one that is not open", async () => {
    issues = [issue({ id: 1 })];
    expect((await send("/master-list/issues/1/ignore", "POST", {})).status).toBe(200);
    expect(writes.find(write => write.sql.startsWith("UPDATE member_import_issues SET status = 'ignored'"))!.params).toEqual([1, 1]);
    expect((await send("/master-list/issues/99/ignore", "POST", {})).status).toBe(404);
    expect((await send("/master-list/issues/99/resolve", "POST", {})).status).toBe(404);
  });
});
