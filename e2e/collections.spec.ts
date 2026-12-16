import { seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";

test("search and filters narrow Collection Records", async ({ page, request }) => {
  const { tag } = await seedBranch(request);
  await signIn(page);
  await page.goto("/loans");

  // Search by the tag: only this test's three loans.
  await page.getByPlaceholder("Search loan records").fill(tag);
  for (const name of ["Ana Garcia", "Ben Reyes", "Cora Santos"]) {
    await expect(page.getByText(`${name} ${tag}`).filter({ visible: true }).first()).toBeVisible();
  }

  // PAR 31-60 leaves only Ana (PAR 45).
  await page.getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("dialog", { name: "Filters" });
  await panel.getByRole("button", { name: "PAR 31-60" }).click();
  await panel.getByRole("button", { name: /^Show/ }).click();
  await expect(page.getByRole("button", { name: "Filters (1 active)" })).toBeVisible();
  await expect(page.getByText(`Ana Garcia ${tag}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`Ben Reyes ${tag}`)).toHaveCount(0);
  await expect(page.getByText(`Cora Santos ${tag}`)).toHaveCount(0);

  // Swap to "Amount due over ₱50,000": only Ben (₱62,000). PAR is removed from its chip under the search box.
  await page.getByRole("button", { name: "Remove filter: PAR 31-60" }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  await panel.getByRole("button", { name: "Over ₱50,000" }).click();
  await panel.getByRole("button", { name: /^Show/ }).click();
  await expect(page.getByText(`Ben Reyes ${tag}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`Ana Garcia ${tag}`)).toHaveCount(0);

  // Clearing brings all three back.
  await page.getByRole("button", { name: "Filters (1 active)" }).click();
  await panel.getByRole("button", { name: "Clear all" }).click();
  await panel.getByRole("button", { name: /^Show/ }).click();
  await expect(page.getByText(`Cora Santos ${tag}`).filter({ visible: true }).first()).toBeVisible();
});

test("the Released date filter takes a custom range", async ({ page, request }) => {
  const { tag } = await seedBranch(request);   // Ana and Ben released 2026-01-15, Cora 2026-03-10
  await signIn(page);
  await page.goto("/loans");
  await page.getByPlaceholder("Search loan records").fill(tag);
  await expect(page.getByText(`Ana Garcia ${tag}`).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("dialog", { name: "Filters" });
  await panel.getByRole("button", { name: "Pick dates" }).click();
  await panel.getByLabel("Released from").fill("2026-03-01");
  await panel.getByLabel("Released to").fill("2026-03-31");
  await panel.getByRole("button", { name: /^Show/ }).click();

  await expect(page.getByRole("button", { name: "Filters (1 active)" })).toBeVisible();
  await expect(page.getByText(`Cora Santos ${tag}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`Ana Garcia ${tag}`)).toHaveCount(0);
  await expect(page.getByText(`Ben Reyes ${tag}`)).toHaveCount(0);
});
