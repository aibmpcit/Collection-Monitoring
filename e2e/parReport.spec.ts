import { createRequire } from "node:module";
import path from "node:path";
import { apiToken, createBranch, uniqueTag } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

// The core system's PAR report ("Aging of Loans by Portfolio At Risk Per Loan Product - [AllLoans]")
// is uploaded as it is: the branch's first upload makes the master list, then the manager uploads the
// same report every week to update all loans.
test.skip(({ isMobile }) => isMobile, "Uploads are done on a computer.");

// A 1x1 PNG, as proof of payment.
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082", "hex").toString("base64");
const XLSX: typeof import("xlsx") = createRequire(path.resolve("client/package.json"))("xlsx");

interface ParLoan { name: string; code: string; account: string; product: string; balance: number; arrears: number; bucket?: number }

/** An .xls laid out like the PAR report: title block, two-row headings, product heading and total, grand total. */
function parReport(branchName: string, loans: ParLoan[], asOf = "30/09/2026") {
  const blank = () => Array(22).fill("");
  const at = (cells: Record<number, unknown>) => blank().map((_, column) => cells[column] ?? "");
  const rows = [
    at({ 9: `Barbaza MPC - ${branchName}` }), blank(),
    at({ 9: "Aging of Loans by Portfolio At Risk Per Loan Product - [AllLoans]" }), blank(),
    at({ 8: "Date As Of :", 9: asOf }), blank(),
    at({ 0: "AllLoans" }),
    at({ 7: "Date", 10: "No. of Days", 11: "Loan", 12: "Current", 15: "Past Due (No. of Days)" }),
    ["Member Name", "", "Member Code", "Loan Acct. No.", "Loan Product", "", "", "Release", "Maturity", "Loan Amount", "Loan Balance",
      "Past Dues", "Status", "Due", "Arears", "1 to  30", "31  to 60", "61 to 90", "91 to 180", "181 to 365", "over 365", "Total"],
    at({ 0: "Salary Loan" }),
    // Release 2026-07-03, maturity 2027-11-03 (Excel day numbers, as the report stores them).
    ...loans.map(loan => at({ 0: loan.name, 2: loan.code, 3: loan.account, 4: loan.product, 7: 46206, 8: 46694, 9: 50000, 10: loan.balance,
      13: 0, 14: loan.arrears, ...(loan.bucket !== undefined ? { [loan.bucket]: loan.balance } : {}), 21: loan.bucket !== undefined ? loan.balance : 0 })),
    at({ 0: "TOTAL  Salary Loan", 10: loans.reduce((sum, loan) => sum + loan.balance, 0) }),
    at({ 0: "Grand Total :" }),
    at({ 10: loans.reduce((sum, loan) => sum + loan.balance, 0) })
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "rptAgingPerLoanProduct");
  return XLSX.write(workbook, { type: "buffer", bookType: "biff8" }) as Buffer;
}

test("the PAR report is the first upload, then the manager's weekly update of all loans", async ({ page, request }) => {
  test.setTimeout(120_000);
  const tag = uniqueTag();
  const token = await apiToken(request);
  const branch = await createBranch(request, token, tag);
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const manager = { username: `e2e-mgr-par-${tag}`.toLowerCase(), password: "E2e-Manager-123" };
  expect((await request.post(`${API_BASE}/staff`, { ...auth, data: { ...manager, branchId: branch.id, role: "branch_admin" } })).ok()).toBe(true);

  const ana = { name: `CRUZ, ANA ${tag}`, code: `002C${tag}1`, account: `0021${tag}1`, product: "Salary Loan", balance: 40000, arrears: 2500, bucket: 15 };
  const ben = { name: `REYES, BEN ${tag}`, code: `002C${tag}2`, account: `0021${tag}2`, product: "Salary Loan", balance: 20000, arrears: 0 };
  const cora = { name: `SANTOS, CORA ${tag}`, code: `002C${tag}3`, account: `0021${tag}3`, product: "Salary Loan", balance: 9000, arrears: 3000, bucket: 20 };

  // 1. First upload (super admin): the report adds the branch's members and their loans.
  await signIn(page);
  await page.goto("/loans");
  await page.getByRole("button", { name: "Upload loans" }).click();
  let upload = page.getByRole("dialog", { name: /^(Import loans|Loans imported)$/ });
  await upload.getByLabel("Select branch for loan import").selectOption(String(branch.id));
  await upload.getByLabel("Loan spreadsheet").setInputFiles({ name: `PAR REPORT ${tag}.xls`, mimeType: "application/vnd.ms-excel", buffer: parReport(branch.name, [ana, ben, cora]) });
  await expect(upload.getByText("3 loans will be imported")).toBeVisible();
  await expect(upload.getByText(/3 members will be added/)).toBeVisible();
  await upload.getByRole("button", { name: "Import 3 loans" }).click();
  await expect(upload.getByText(/3 loans imported/)).toBeVisible();

  const loan = async (account: string, settled = false) => {
    const response = await request.get(`${API_BASE}/loans?page=1&pageSize=5&search=${encodeURIComponent(account)}${settled ? "&settled=true" : ""}`, auth);
    const { items } = await response.json() as { items: Array<{ id: number; loanAccountNo: string; status: string; loanBalance: number; total: number; parAge: number }> };
    return items.find(item => item.loanAccountNo === account);
  };
  // Total is what is due (the arrears), not the balance at risk; PAR age is the start of the oldest range.
  expect(await loan(cora.account)).toMatchObject({ total: 3000, parAge: 366, status: "overdue" });

  // During the week a collector records ₱1,000 from Cora, but the core system hasn't posted it yet.
  const coraLoan = await loan(cora.account);
  const paid = await request.post(`${API_BASE}/loans/${coraLoan!.id}/payments`, { ...auth, data: {
    amount: 1000, orNo: `OR-${tag}`, collectedAt: "2026-12-10T10:00", paymentStatus: "partial",
    proof: { kind: "photo", data: PNG, name: "proof.png", capturedAt: "2026-12-10T10:00" }
  } });
  expect(paid.status()).toBe(201);

  // 2. A week later the manager uploads the same report: Ana paid some, Ben paid off (gone from the
  //    report), Cora took a second loan, and a new member code appears. Cora's balance hasn't moved.
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  await signIn(page, manager);
  await page.goto("/loans");
  await page.getByRole("button", { name: "Upload loans" }).click();
  upload = page.getByRole("dialog", { name: /^(Import loans|Loans imported)$/ });
  const coraSecond = { ...cora, account: `0021${tag}4`, product: "Emergency Loan", balance: 5000, arrears: 0, bucket: undefined };
  const dan = { name: `UY, DAN ${tag}`, code: `002C${tag}9`, account: `0021${tag}9`, product: "Salary Loan", balance: 7000, arrears: 0 };
  await upload.getByLabel("Loan spreadsheet").setInputFiles({
    name: `PAR REPORT week 2 ${tag}.xls`, mimeType: "application/vnd.ms-excel",
    buffer: parReport(branch.name, [{ ...ana, balance: 37500, arrears: 0, bucket: undefined }, cora, coraSecond, dan], "14/12/2026")
  });
  await expect(upload.getByText("3 loans will be imported")).toBeVisible();
  await expect(upload.getByText(/members will be added/)).toHaveCount(0);
  await expect(upload.getByText("1 row held for checking, not imported")).toBeVisible();
  await expect(upload.getByText("1 loan doesn't match what collectors recorded")).toBeVisible();
  // Ana's figures moved, Cora's didn't: both are saved, but the summary tells them apart.
  await expect(upload.getByText("1 new · 1 changed · 1 unchanged")).toBeVisible();
  await expect(upload.getByRole("button", { name: "Changed loans" })).toBeVisible();
  // The report lists every loan, so Ben's loan, no longer in it, moves to Settled Accounts.
  await expect(upload.getByRole("switch", { name: /Move loans that are not in this file to Settled Accounts/ })).toBeChecked();
  await upload.getByRole("button", { name: "See rows" }).click();
  await expect(upload.getByRole("list", { name: "Rows to check" })).toContainText(`Member code ${dan.code} is not in the master list`);
  await upload.getByRole("button", { name: "Import 3 loans" }).click();
  await expect(upload.getByText(/3 loans imported/)).toBeVisible();
  await expect(upload.getByText("1 collection conflict to check in Upload Issues")).toBeVisible();

  // 3. Upload Issues: the conflict is listed beside the held row; the manager checks it and marks it checked.
  await upload.getByRole("button", { name: /^Review / }).click();
  await page.getByLabel("Search upload issues").fill(cora.account);
  const issues = page.locator("table").filter({ hasText: "Actions" });
  await expect(issues).toContainText("₱1,000.00 collected since the last upload (1 payment), but the balance did not go down (₱9,000.00 → ₱9,000.00)");
  await page.screenshot({ path: "test-results/collection-conflict-1280.png", fullPage: true });
  await issues.getByRole("button", { name: `Mark the collection conflict on ${cora.account} checked` }).click();
  const check = page.getByRole("dialog", { name: `Mark ${cora.account} checked?` });
  await check.getByLabel("What you found (optional)").fill("Payment not yet posted in the core system");
  await check.getByRole("button", { name: "Mark checked" }).click();
  await expect(page.getByText(`${cora.account} marked checked.`)).toBeVisible();
  await expect(issues.getByRole("button", { name: /Mark the collection conflict/ })).toHaveCount(0);

  // The uploaded figures were saved; the payment is compared only once, so the conflict doesn't come back.
  expect(await loan(cora.account)).toMatchObject({ loanBalance: 9000 });

  expect(await loan(ana.account)).toMatchObject({ loanBalance: 37500, total: 0, parAge: 0, status: "active" });
  expect((await loan(ben.account, true))?.status).toBe("closed");
  expect(await loan(coraSecond.account)).toMatchObject({ loanBalance: 5000, status: "active" });
  expect(await loan(dan.account)).toBeUndefined();

  // 4. Upload history: both uploads, the weekly one with what it changed.
  await page.goto("/loans");
  await page.getByRole("button", { name: "Upload loans" }).click();
  upload = page.getByRole("dialog", { name: /^(Import loans|Loans imported)$/ });
  await upload.getByRole("button", { name: "Upload history" }).click();
  const history = upload.getByRole("list", { name: "Recent uploads" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(history.getByRole("listitem").first()).toContainText("1 new · 1 changed · 1 unchanged · 1 to Settled Accounts · 1 held");
});
