import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createAccount, seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

// UI/UX check: automated WCAG 2.2 AA scan (axe) of each screen, nothing wider than the screen, and on
// phones tap targets big enough for thumbs. Admin screens are checked on a computer, collector and
// LAS screens on phones. Screenshots go to test-results/uiux/ for a look by eye.

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function scan(page: Page, name: string, include?: string) {
  await page.waitForLoadState("networkidle");
  // Let fade-ins finish: colours measured mid-animation give false contrast failures.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .map(animation => animation.finished.catch(() => undefined))));
  let builder = new AxeBuilder({ page }).withTags(WCAG);
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const summary = violations.map(item => `${item.id} (${item.impact}): ${item.nodes.slice(0, 3).map(node => node.target.join(" ")).join(" | ")}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.screenshot({ path: `test-results/uiux/${name}.png`, fullPage: true });
  expect(summary, `${name}: accessibility violations`).toEqual([]);
  expect(overflow, `${name} is wider than the screen`).toBeLessThanOrEqual(0);
}

/** Visible buttons, links and form controls smaller than 44 px on their short side, for phone screens. */
async function smallTargets(page: Page) {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("main button, main a[href], main select, main input:not([type=hidden]), nav button, nav a[href]"))
    .filter(element => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && !element.closest("[aria-hidden=true]");
    })
    .filter(element => {
      const box = element.getBoundingClientRect();
      // Checkboxes and radios sit inside a larger label; inline text links are exempt (WCAG 2.5.8).
      if (element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type) && element.closest("label")) return false;
      return Math.min(box.width, box.height) < 44;
    })
    .map(element => `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40)}" ${Math.round(element.getBoundingClientRect().width)}x${Math.round(element.getBoundingClientRect().height)}`));
}

test.describe("admin screens (computer)", () => {
  test.skip(({ isMobile }) => isMobile, "Admin screens are desktop only.");

  for (const width of [1280, 1024]) {
    test(`super admin screens at ${width}px`, async ({ page, request }) => {
      test.setTimeout(180_000);
      const { tag, token, branch } = await seedBranch(request);
      // One held row, so the Upload Issues tab has content.
      await request.post(`${API_BASE}/loans/bulk`, { headers: { Authorization: `Bearer ${token}` }, data: { branchId: branch.id, closeMissing: false, rows: [{
        row: 2, cifKey: `C-${tag}-H`, loanAccountNo: `LN-${tag}-H`, memberName: `Held ${tag}`, loanType: "", dateRelease: "2026-01-15", maturityDate: "2027-01-15"
      }] } });
      await page.setViewportSize({ width, height: 900 });
      await signIn(page);
      for (const [path, name] of [
        ["/dashboard", "dashboard"], ["/loans", "collections"], ["/loans?tab=issues", "upload-issues"], ["/borrowers", "members"],
        ["/collector-history", "history"], ["/staff", "accounts"], ["/branches", "branches"], ["/reports", "reports"],
        ["/settings", "settings"], ["/settled", "settled"]
      ]) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
        await scan(page, `admin-${width}-${name}`);
      }

      // Dialogs: Add Member and the loan upload.
      await page.goto("/borrowers");
      await page.getByRole("button", { name: "Add Member" }).click();
      await scan(page, `admin-${width}-add-member-dialog`, "[role=dialog]");
      await page.keyboard.press("Escape");
      await page.goto("/loans");
      await page.getByRole("button", { name: "Upload loans" }).click();
      await scan(page, `admin-${width}-upload-dialog`, "[role=dialog]");
    });
  }

  test("manager screens", async ({ page, request }) => {
    test.setTimeout(120_000);
    const { tag, token, branch } = await seedBranch(request);
    const account = { username: `e2e-mgr-ui-${tag}`.toLowerCase(), password: "E2e-Manager-123" };
    expect((await request.post(`${API_BASE}/staff`, { headers: { Authorization: `Bearer ${token}` }, data: { ...account, branchId: branch.id, role: "branch_admin" } })).ok()).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, account);
    for (const [path, name] of [["/dashboard", "dashboard"], ["/loans", "collections"], ["/loans?tab=issues", "upload-issues"], ["/staff", "accounts"], ["/reports", "reports"]]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await scan(page, `manager-${name}`);
    }
  });

  test("the Upload Issues tab works with the keyboard alone", async ({ page, request }) => {
    const { tag, token, branch } = await seedBranch(request);
    await request.post(`${API_BASE}/loans/bulk`, { headers: { Authorization: `Bearer ${token}` }, data: { branchId: branch.id, closeMissing: false, rows: [{
      row: 2, cifKey: `C-${tag}-H`, loanAccountNo: `LN-${tag}-H`, memberName: `Held ${tag}`, loanType: "", dateRelease: "2026-01-15", maturityDate: "2027-01-15"
    }] } });
    await signIn(page);
    await page.goto("/loans?tab=issues");
    await page.getByLabel("Search upload issues").fill(tag);
    await expect(page.getByText(/^1 row\(s\) shown/)).toBeVisible();
    const ignore = page.locator("table").getByRole("button", { name: "Ignore row 2" });
    await expect(ignore).toBeVisible();
    await ignore.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Ignore row 2?" });
    await expect(dialog).toBeVisible();
    await page.keyboard.type("Checked with the branch");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Row 2 ignored.")).toBeVisible();
  });
});

test.describe("collector and LAS screens (phone)", () => {
  test.skip(({ isMobile }) => !isMobile, "Field screens are phone first.");

  for (const role of ["staff", "las"] as const) {
    for (const width of [412, 375]) {
      test(`${role === "staff" ? "collector" : "LAS"} screens at ${width}px`, async ({ page, request }) => {
        test.setTimeout(120_000);
        const { tag, token, branch } = await seedBranch(request);
        const account = await createAccount(request, token, branch.id, role, tag);
        await page.setViewportSize({ width, height: 860 });
        await signIn(page, account);
        const paths = role === "staff" ? ["/today", "/collector-history"] : ["/today", "/branch", "/collector-history"];
        const small: string[] = [];
        for (const path of paths) {
          await page.goto(path);
          await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
          await scan(page, `${role}-${width}-${path.slice(1)}`);
          small.push(...(await smallTargets(page)).map(item => `${path}: ${item}`));
        }
        // Record visit sheet from Today.
        await page.goto("/today");
        await page.getByRole("button", { name: /^Record visit for/ }).first().click();
        await expect(page.locator("dialog[open]")).toBeVisible();
        await scan(page, `${role}-${width}-record-visit`, "dialog[open]");
        expect(small, "tap targets under 44 px").toEqual([]);
      });
    }
  }
});
