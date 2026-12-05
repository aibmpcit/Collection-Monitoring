import type { APIRequestContext } from "@playwright/test";
import { apiToken, createAccount, loanIdFor, seedBranch } from "./data";
import { expect, test } from "./helpers";
import { API_BASE } from "./ports";

// Role and branch boundaries, checked against the API directly the way someone skipping the UI
// would. The screens hide what a role can't do; these tests make sure the server refuses it too.
// API only, so they run once (desktop), not again for the phone layout.
test.skip(({ isMobile }) => isMobile, "API checks don't depend on the screen size.");

type Method = "get" | "post" | "patch" | "delete";

async function status(request: APIRequestContext, method: Method, path: string, token?: string, data?: unknown) {
  const response = await request[method](`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    data
  });
  return response.status();
}

const LOAN_EDIT = {
  loanAccountNo: "HACKED-1", loanType: "Salary Loan", dateRelease: "2026-01-15", maturityDate: "2027-01-15",
  loanAmount: 1, loanBalance: 0, principalDue: 0, penaltyDue: 0, interest: 0, otherCharges: 0, total: 0, parAge: 0
};

test("the API refuses requests without a valid sign-in", async ({ request }) => {
  expect(await status(request, "get", "/health")).toBe(200);
  for (const path of ["/loans", "/staff", "/auth/me", "/dashboard/metrics", "/collection-history"]) {
    expect(await status(request, "get", path), `GET ${path} without a token`).toBe(401);
  }
  // A made-up token, and an unsigned ("alg: none") token claiming to be user 1, a super admin.
  const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from('{"id":1,"role":"super_admin"}').toString("base64url")}.`;
  for (const token of ["not-a-token", unsigned]) {
    expect(await status(request, "get", "/loans", token)).toBe(401);
  }
});

for (const role of ["staff", "las"] as const) {
  const name = role === "staff" ? "collectors" : "LAS";

  test(`${name} can't use admin-only API routes`, async ({ request }) => {
    const { tag, token: adminToken, branch, loans } = await seedBranch(request);
    const account = await createAccount(request, adminToken, branch.id, role, tag);
    const token = await apiToken(request, account);
    const loanId = await loanIdFor(request, adminToken, loans[0].loanAccountNo);
    const loanBefore = await (await request.get(`${API_BASE}/loans/${loanId}`, { headers: { Authorization: `Bearer ${adminToken}` } })).json();
    // A complete, valid edit, so only the role check can stop it.
    const edit = { ...LOAN_EDIT, borrowerId: loanBefore.borrowerId ?? loanBefore.borrower_id };

    const forbidden: Array<[Method, string, unknown?]> = [
      ["get", "/staff"],
      ["post", "/staff", { username: `x-${tag}`, password: "Long-Enough-1", branchId: branch.id, role: "branch_admin" }],
      ["get", "/branches"],
      ["post", "/branches", { code: `X${tag}`, name: "X" }],
      ["get", "/reports/summary"],
      ["get", "/reports/users"],
      ["get", "/analytics/overview"],
      ["post", "/loans/bulk", { rows: [], branchId: branch.id }],
      ["delete", "/loans/bulk", { ids: [loanId] }],
      ["delete", `/loans/${loanId}`],
      ["patch", `/loans/${loanId}`, edit],
      ["patch", `/loans/${loanId}/penalty`, { penalty: 0 }],
      ["delete", "/payments/bulk", { ids: [1] }],
      ["delete", "/loans/remarks/bulk", { ids: [1] }]
    ];
    for (const [method, path, data] of forbidden) {
      expect(await status(request, method, path, token, data), `${role}: ${method.toUpperCase()} ${path}`).toBe(403);
    }

    // The loan is unchanged.
    const loanAfter = await (await request.get(`${API_BASE}/loans/${loanId}`, { headers: { Authorization: `Bearer ${adminToken}` } })).json();
    expect(loanAfter.loanAccountNo ?? loanAfter.loan_account_no).toBe(loans[0].loanAccountNo);
  });

  test(`${name} can't see or change another branch's records`, async ({ request }) => {
    const mine = await seedBranch(request);
    const other = await seedBranch(request);
    const account = await createAccount(request, mine.token, mine.branch.id, role, mine.tag);
    const token = await apiToken(request, account);
    const otherLoanId = await loanIdFor(request, other.token, other.loans[0].loanAccountNo);

    // Another branch's loan answers 404, exactly like a loan that doesn't exist.
    expect(await status(request, "get", `/loans/${otherLoanId}`, token)).toBe(404);
    expect(await status(request, "get", `/loans/${otherLoanId}/payments`, token)).toBe(404);
    expect(await status(request, "get", `/loans/${otherLoanId}/remarks`, token)).toBe(404);
    expect(await status(request, "post", `/loans/${otherLoanId}/remarks`, token, { remark: "x", remarkCategory: "visited" })).toBe(404);

    // Lists don't include it either.
    const list = await request.get(`${API_BASE}/loans?page=1&pageSize=20&search=${other.tag}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(list.ok()).toBe(true);
    expect((await list.json()).items).toHaveLength(0);
  });
}

test("a branch admin can't create a super admin or touch another branch", async ({ request }) => {
  const mine = await seedBranch(request);
  const other = await seedBranch(request);
  const admin = { username: `e2e-ba-${mine.tag}`.toLowerCase(), password: "E2e-Branch-123" };
  const created = await request.post(`${API_BASE}/staff`, {
    headers: { Authorization: `Bearer ${mine.token}` },
    data: { ...admin, branchId: mine.branch.id, role: "branch_admin" }
  });
  expect(created.ok()).toBe(true);
  const token = await apiToken(request, admin);
  const otherLoanId = await loanIdFor(request, other.token, other.loans[0].loanAccountNo);

  expect(await status(request, "post", "/staff", token, { username: `sa-${mine.tag}`, password: "Long-Enough-1", branchId: mine.branch.id, role: "branch_admin" })).toBe(403);
  expect(await status(request, "patch", "/staff/1", token, { role: "branch_admin" })).toBe(403);
  expect(await status(request, "get", `/loans/${otherLoanId}`, token)).toBe(404);
  expect(await status(request, "patch", `/loans/${otherLoanId}`, token, LOAN_EDIT)).toBe(404);
  expect(await status(request, "delete", `/loans/${otherLoanId}`, token)).toBe(404);
});
