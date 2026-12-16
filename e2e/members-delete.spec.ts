import { seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";

test.skip(({ isMobile }) => isMobile, "Members are managed on a computer.");

test("deleting members who have loans keeps them and says so plainly, not as an error", async ({ page, request }) => {
  const { tag, loans } = await seedBranch(request);
  await signIn(page);
  await page.goto("/borrowers");
  await page.getByLabel("Search borrowers").fill(tag);
  for (const loan of loans) await page.getByLabel(`Select ${loan.memberName}`).locator("visible=true").check();
  await page.getByRole("button", { name: `Delete Selected (${loans.length})` }).click();
  await page.getByRole("button", { name: "Delete Selected Members" }).click();

  await expect(page.getByText(`No members were deleted. ${loans.length} kept: ${loans.length} have loans (open or settled), so they stay with their loan records.`)).toBeVisible();
  await expect(page.getByText("Unable to complete", { exact: false })).toHaveCount(0);
  // They are all still there.
  for (const loan of loans) await expect(page.getByLabel(`Select ${loan.memberName}`).locator("visible=true")).toBeVisible();
});
