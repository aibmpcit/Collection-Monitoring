import { createAccount, seedBranch } from "./data";
import { ADMIN, expect, signIn, test } from "./helpers";

test("rejects a wrong password", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password", { exact: true }).fill("not-the-password");
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/login/);
});

test("an admin can sign in and open Collection Records", async ({ page }) => {
  await signIn(page);
  await page.goto("/loans");
  await expect(page.getByPlaceholder("Search loan records")).toBeVisible();
  // Admins get the Filters and Export buttons beside the search box.
  await expect(page.getByRole("button", { name: "Filters" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export loan records" })).toBeVisible();
});

test("an admin lands on the Dashboard after signing in", async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/dashboard$/);
});

for (const role of ["staff", "las"] as const) {
  test(`${role === "staff" ? "collectors" : "LAS"} land on Today after signing in`, async ({ page, request }) => {
    const { tag, token, branch } = await seedBranch(request);
    const account = await createAccount(request, token, branch.id, role, tag);
    await signIn(page, account);
    await expect(page).toHaveURL(/\/today$/);
    await expect(page.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    await expect(page.getByPlaceholder("Search loan records")).toBeVisible();
    // Opening the site root later also goes to Today.
    await page.goto("/");
    await expect(page).toHaveURL(/\/today$/);
  });
}

test("LAS see the whole branch on the Branch tab", async ({ page, request }) => {
  const { tag, token, branch } = await seedBranch(request);
  const account = await createAccount(request, token, branch.id, "las", tag);
  await signIn(page, account);
  await page.goto("/branch");
  await expect(page.getByRole("heading", { level: 1, name: "Branch" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Payments" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
});
