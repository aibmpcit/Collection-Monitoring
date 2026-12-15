import { seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

// Data validation before an upload: the super admin uploads the master list of members, then a
// delinquent / past due file is checked against it. Rows that don't match are held in the
// Upload issues tab, where a name conflict can be imported with the master list's name.
test.skip(({ isMobile }) => isMobile, "Uploads are done on a computer; the phone layout is checked by resizing below.");

const csv = (lines: string[][]) => Buffer.from(lines.map(line => line.join(",")).join("\n"));

test("loans are checked against the master list and held rows can be fixed in Upload issues", async ({ page, request }) => {
  const { tag, token, branch, loans } = await seedBranch(request);
  const [ana, ben, cora] = loans;

  await signIn(page);

  // 1. Master list: Ben's registered name differs from the one the loan system uses.
  await page.goto("/borrowers");
  await page.getByRole("button", { name: "Master List" }).click();
  const master = page.getByRole("dialog", { name: "Upload Master List of Members" });
  await master.getByLabel("Master list spreadsheet").setInputFiles({
    name: `members-${tag}.csv`, mimeType: "text/csv",
    buffer: csv([
      ["CIF Key", "Member Name", "Branch", "Status"],
      [ana.cifKey, ana.memberName, branch.code, "active"],
      [ben.cifKey, `Benito Reyes ${tag}`, branch.code, "active"],
      [cora.cifKey, cora.memberName, branch.code, "resigned"]
    ])
  });
  await master.getByRole("button", { name: "Check File" }).click();
  await expect(master.getByText(`Ready to save members-${tag}.csv: 3 of 3 row(s)`)).toBeVisible();
  await expect(master.getByText(`Name: Ben Reyes ${tag} → Benito Reyes ${tag}`)).toBeVisible();
  await master.screenshot({ path: "test-results/master-list-review.png" });
  await master.getByRole("button", { name: "Save 3 member(s)" }).click();
  await expect(master.getByText(/^Saved members-/)).toBeVisible();
  await master.getByRole("button", { name: "Done" }).click();

  // 2. The branch's past due file: Ana is fine, Ben carries the old name, one member is unknown.
  await page.goto("/loans");
  await page.getByRole("button", { name: "Import CSV" }).click();
  // The title changes to "Loans imported" on the last step.
  const upload = page.getByRole("dialog", { name: /^(Import loans|Loans imported)$/ });
  await upload.getByLabel("Select branch for loan import").selectOption(String(branch.id));
  const header = ["Member Code", "Member Name", "Loan Account Number", "Loan Product", "Release Date", "Maturity", "Loan Amount", "Loan Balance", "Principal Arrears", "Interest", "Fines", "Total", "PAR Age"];
  const amounts = ["50000", "20000", "5000", "500", "0", "5500", "30"];
  await upload.getByLabel("Loan spreadsheet").setInputFiles({
    name: `past-due-${tag}.csv`, mimeType: "text/csv",
    buffer: csv([
      header,
      [ana.cifKey, ana.memberName, ana.loanAccountNo, "Salary Loan", "2026-01-15", "2027-01-15", ...amounts],
      [ben.cifKey, `Ben Reyes ${tag}`, ben.loanAccountNo, "Salary Loan", "2026-01-15", "2027-01-15", ...amounts],
      [`C-${tag}-404`, `Dan Uy ${tag}`, `LN-${tag}-404`, "Salary Loan", "2026-01-15", "2027-01-15", ...amounts]
    ])
  });
  // The file is checked as soon as it is chosen: one plain review.
  await expect(upload.getByText("1 loan will be imported")).toBeVisible();
  // Only shown when the branch has open loans that are not in the file; this file is partial.
  const moveMissing = upload.getByRole("switch", { name: /Move loans that are not in this file to Settled Accounts/ });
  // The input is visually hidden; people click the drawn switch, which is its label.
  if (await moveMissing.count()) {
    await upload.locator("label", { has: page.getByRole("switch", { name: /Move loans that are not in this file to Settled Accounts/ }) }).click();
    await expect(moveMissing).not.toBeChecked();
  }
  await expect(upload.getByText("2 rows held for checking, not imported")).toBeVisible();
  await upload.getByRole("button", { name: "See rows" }).click();
  const held = upload.getByRole("list", { name: "Rows to check" });
  await expect(held.getByText(`Name "Ben Reyes ${tag}" does not match the master list ("Benito Reyes ${tag}")`)).toBeVisible();
  await expect(held.getByText(`Member code C-${tag}-404 is not in the master list`)).toBeVisible();
  await upload.screenshot({ path: "test-results/upload-review.png" });
  await upload.getByRole("button", { name: "Import 1 loan" }).click();
  await expect(upload.getByText("1 loan imported")).toBeVisible();

  // 3. Upload issues, straight from the Done step: both held rows are listed; the conflict is imported with the master list name.
  await upload.getByRole("button", { name: "Review 2 held rows" }).click();
  await expect(page.getByRole("tab", { name: /Upload Issues/ })).toHaveAttribute("aria-selected", "true");
  await page.getByLabel("Search upload issues").fill(tag);
  const table = page.locator("table").filter({ hasText: "Actions" });
  await expect(table.getByRole("row")).toHaveCount(3);
  await page.screenshot({ path: "test-results/upload-issues-1280.png", fullPage: true });

  await table.getByRole("button", { name: new RegExp(`Use master list name Benito Reyes ${tag} for row 3`) }).click();
  await expect(page.getByText(`Row 3 (${ben.loanAccountNo}) was imported.`)).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText(`Member code C-${tag}-404 is not in the master list`);

  // The unknown member's loan was not created.
  const search = await request.get(`${API_BASE}/loans?page=1&pageSize=5&search=${encodeURIComponent(`LN-${tag}-404`)}`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await search.json()).total).toBe(0);

  // Phone width: the issues list stacks as cards with full-width controls and nothing overflows.
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(page.getByRole("list", { name: "Upload issues" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: "test-results/upload-issues-375.png", fullPage: true });
});

