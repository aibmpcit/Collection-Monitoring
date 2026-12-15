import { apiToken, createAccount, loanIdFor, seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

// Settings: a super admin manages the Action Taken categories, and the change reaches the forms.
test.skip(({ isMobile }) => isMobile, "Settings is a computer screen for super admins.");

test("a super admin adds and hides an Action Taken category, and the forms follow", async ({ page, request }) => {
  const { tag, token, loans } = await seedBranch(request);
  const loanId = await loanIdFor(request, token, loans[0].loanAccountNo);
  const name = `Sent text ${tag}`;

  await signIn(page);
  await page.locator("aside.side-panel").hover();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.getByRole("button", { name: "Manage Action Taken categories" }).click();
  const settings = page.getByRole("dialog", { name: "Action Taken categories" });
  await settings.getByLabel("New category").fill(name);
  await settings.getByRole("button", { name: "Add", exact: true }).click();
  await expect(settings.getByRole("button", { name })).toBeVisible();

  // The new category is a choice when recording an action taken, and saves under its name.
  await page.goto(`/loan-details/${loanId}`);
  await page.getByRole("button", { name: "Add Action Taken" }).click();
  const dialog = page.getByRole("dialog", { name: "Add Action Taken" });
  await dialog.getByRole("combobox", { name: "Category" }).selectOption({ label: name });
  await dialog.getByRole("textbox").first().fill(`Texted the member ${tag}`);
  await dialog.getByRole("button", { name: /^Save/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`Texted the member ${tag}`)).toBeVisible();
  await expect(page.getByText(name, { exact: false }).first()).toBeVisible();

  // Hidden: no longer offered, but the saved record keeps its category name.
  await page.goto("/settings");
  await page.getByRole("button", { name: "Manage Action Taken categories" }).click();
  const again = page.getByRole("dialog", { name: "Action Taken categories" });
  await again.getByRole("button", { name }).click();
  await again.getByRole("button", { name: "Hide" }).click();
  await expect(again.getByRole("button", { name: "Show again" })).toBeVisible();
  await page.goto(`/loan-details/${loanId}`);
  await expect(page.getByText(`Texted the member ${tag}`)).toBeVisible();
  await page.getByRole("button", { name: "Add Action Taken" }).click();
  await expect(page.getByRole("dialog", { name: "Add Action Taken" }).getByRole("option", { name })).toHaveCount(0);
});

test("only super admins can see or change Settings", async ({ page, request }) => {
  const { tag, token, branch } = await seedBranch(request);
  for (const role of ["staff", "las"] as const) {
    const account = await createAccount(request, token, branch.id, role, `${tag}${role}`);
    const accountToken = await apiToken(request, account);
    const headers = { Authorization: `Bearer ${accountToken}` };
    expect((await request.get(`${API_BASE}/settings/remark-categories`, { headers })).status()).toBe(200);
    expect((await request.post(`${API_BASE}/settings/remark-categories`, { headers, data: { label: "Sneaky" } })).status()).toBe(403);
    expect((await request.patch(`${API_BASE}/settings/remark-categories/visited`, { headers, data: { active: false } })).status()).toBe(403);
  }
  const collector = await createAccount(request, token, branch.id, "staff", `${tag}ui`);
  await signIn(page, collector);
  await page.goto("/settings");
  await expect(page).not.toHaveURL(/\/settings$/);
});
