import { createAccount, createBranch, apiToken, uniqueTag } from "./data";
import { expect, signIn, test } from "./helpers";
import { API_BASE } from "./ports";

test.skip(({ isMobile }) => isMobile, "The Activity log is a computer screen for super admins.");

// The Activity log (super admins only) shows sign-ins, sign-outs and failed sign-ins next to every change.
test("a super admin sees a LAS account's failed sign-in, sign-in and sign-out", async ({ page, request }) => {
  const tag = uniqueTag();
  const token = await apiToken(request);
  const branch = await createBranch(request, token, tag);
  const las = await createAccount(request, token, branch.id, "las", tag);

  expect((await request.post(`${API_BASE}/auth/login`, { data: { username: las.username, password: "wrong-password" } })).status()).toBe(401);
  const login = await request.post(`${API_BASE}/auth/login`, { data: las });
  expect(login.ok()).toBe(true);
  const lasToken = (await login.json()).token as string;
  const headers = { Authorization: `Bearer ${lasToken}` };
  // Only super admins can read the log.
  expect((await request.get(`${API_BASE}/audit-log`, { headers })).status()).toBe(403);
  expect((await request.post(`${API_BASE}/auth/logout`, { headers })).ok()).toBe(true);

  await signIn(page);
  await page.getByRole("link", { name: "Activity log" }).first().click();
  await expect(page.getByRole("heading", { name: "Activity log" })).toBeVisible();
  await page.getByRole("button", { name: /^Filters/ }).click();
  const panel = page.getByRole("dialog", { name: "Filters" });
  await panel.getByRole("button", { name: "Sign-ins" }).click();
  await panel.getByLabel("Filter by person").selectOption({ label: las.username });
  await panel.getByRole("button", { name: /^Show/ }).click();

  const table = page.getByRole("table", { name: /Activity log/ });
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("row").nth(1)).toContainText("Signed out");
  await expect(table.getByRole("row").nth(2)).toContainText("Signed in");
  await expect(table.getByRole("row").nth(3)).toContainText("Failed sign-in: wrong password");
});
