import type { Page } from "@playwright/test";
import { createAccount, seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

// Smoke test: every page each role can open loads with a heading, no crash, no console errors and
// no failed API requests. Quick to run after any change: npm run test:e2e -- smoke.spec.ts

function watchForProblems(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", error => problems.push(`page crash: ${error.message}`));
  page.on("console", message => { if (message.type() === "error") problems.push(`console: ${message.text()}`); });
  page.on("response", response => {
    if (response.url().includes("/api/") && response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  return problems;
}

async function visitAll(page: Page, paths: string[], problems: string[]) {
  for (const path of paths) {
    await page.goto(path);
    await expect(page, `${path} stays open`).toHaveURL(new RegExp(`${path.replace(/[?]/g, "\\?")}$`));
    await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true }).first(), `${path} has a heading`).toBeVisible();
    await page.waitForLoadState("networkidle");
    // Nothing runs off the right edge (wide tables scroll inside their own box instead).
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} is wider than the screen`).toBeLessThanOrEqual(0);
  }
  expect(problems).toEqual([]);
}

// The phone project checks phone width; these also check the two narrowest common laptop widths.
for (const width of [1024, 1280]) {
  test(`admin pages fit a ${width}px laptop screen`, async ({ page, isMobile }) => {
    test.skip(isMobile, "Laptop widths only.");
    await page.setViewportSize({ width, height: 800 });
    const problems = watchForProblems(page);
    await signIn(page);
    await visitAll(page, ["/dashboard", "/loans", "/borrowers", "/collector-history", "/staff", "/branches", "/reports", "/settled"], problems);
  });
}

// Admins (super admins and managers) work on computers only; phones are for collectors and LAS.
test("every admin page loads cleanly", async ({ page, isMobile }) => {
  test.skip(isMobile, "Admin screens are desktop only.");
  const problems = watchForProblems(page);
  await signIn(page);
  await visitAll(page, ["/dashboard", "/loans", "/loans?tab=issues", "/borrowers", "/collector-history", "/staff", "/branches", "/reports", "/settled", "/reports/overdue", "/settings"], problems);
});

test("every manager page loads cleanly", async ({ page, request, isMobile }) => {
  test.skip(isMobile, "Admin screens are desktop only.");
  const { tag, token, branch } = await seedBranch(request);
  const account = { username: `e2e-mgr-smoke-${tag}`.toLowerCase(), password: "E2e-Manager-123" };
  const created = await request.post(`${API_BASE}/staff`, { headers: { Authorization: `Bearer ${token}` }, data: { ...account, branchId: branch.id, role: "branch_admin" } });
  expect(created.ok()).toBe(true);
  const problems = watchForProblems(page);
  await signIn(page, account);
  await visitAll(page, ["/dashboard", "/loans", "/loans?tab=issues", "/borrowers", "/collector-history", "/staff", "/reports", "/settled"], problems);
});

for (const role of ["staff", "las"] as const) {
  test(`every ${role === "staff" ? "collector" : "LAS"} page loads cleanly`, async ({ page, request }) => {
    const { tag, token, branch } = await seedBranch(request);
    const account = await createAccount(request, token, branch.id, role, tag);
    const problems = watchForProblems(page);
    await signIn(page, account);
    await visitAll(page, role === "staff" ? ["/today", "/collector-history"] : ["/today", "/branch", "/loans", "/collector-history"], problems);
  });
}
