import { seedBranch, uniqueTag } from "./data";
import { expect, signIn, test } from "./helpers";

// The super admin's setup screens, in the order a new branch is set up:
// branch → collector account → member → reports, then signing out.

test("a super admin sets up a branch, a collector and a member through the screens", async ({ page }) => {
  const tag = uniqueTag();
  await signIn(page);

  // Branch
  await page.goto("/branches");
  await page.getByRole("button", { name: "Add Branch" }).click();
  const branchForm = page.getByRole("dialog");
  await branchForm.getByLabel("Branch Code").fill(`B${tag}`.slice(0, 20));
  await branchForm.getByLabel("Branch Name").fill(`Demo Branch ${tag}`);
  await branchForm.getByLabel("Address").fill("Culasi, Antique");
  await branchForm.getByRole("button", { name: "Add Branch" }).click();
  await expect(branchForm).toBeHidden();
  await page.getByPlaceholder("Search code, name, address").fill(tag);
  await expect(page.getByText(`Demo Branch ${tag}`).filter({ visible: true }).first()).toBeVisible();

  // Collector account in that branch
  const username = `demo-${tag}`.toLowerCase();
  await page.goto("/staff");
  await page.getByRole("button", { name: "Add Account" }).click();
  const accountForm = page.getByRole("dialog");
  await accountForm.getByLabel("Full name").fill(`Maria Demo ${tag}`);
  await accountForm.getByLabel("Username").fill(username);
  await accountForm.getByLabel("Password", { exact: true }).fill("Demo-Collector-1");
  const branchSelect = accountForm.getByRole("combobox", { name: /^Branch/ });
  await branchSelect.selectOption(await branchSelect.locator("option", { hasText: `Demo Branch ${tag}` }).getAttribute("value") ?? "");
  await accountForm.getByRole("button", { name: "Add Collector" }).click();
  await expect(accountForm).toBeHidden();
  await page.getByPlaceholder("Search name, username, role, branch").fill(username);
  // The list shows the full name, with the username under it.
  await expect(page.getByText(`Maria Demo ${tag}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(username).filter({ visible: true }).first()).toBeVisible();

  // Member in that branch
  await page.goto("/borrowers");
  await page.getByRole("button", { name: "Add Member" }).click();
  const form = page.getByRole("dialog", { name: "Add Member" });
  await form.getByPlaceholder("CIF Key").fill(`CIF-${tag}`);
  await form.getByPlaceholder("Member Name").fill(`Dina Cruz ${tag}`);
  await form.getByPlaceholder("Contact Info").fill("09171234567");
  await form.getByPlaceholder("Address").fill("Culasi, Antique");
  const memberBranch = form.getByRole("combobox");
  await memberBranch.selectOption(await memberBranch.locator("option", { hasText: `Demo Branch ${tag}` }).getAttribute("value") ?? "");
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();
  await page.getByPlaceholder("Search CIF, member, contact").fill(tag);
  await expect(page.getByText(`Dina Cruz ${tag}`).filter({ visible: true }).first()).toBeVisible();

  // The new collector can sign in and lands on Today.
  await page.evaluate(() => localStorage.clear());
  await signIn(page, { username, password: "Demo-Collector-1" });
  await expect(page).toHaveURL(/\/today$/);
});

test("Reports shows the branch's collections and exports them", async ({ page, request }) => {
  await seedBranch(request);
  await signIn(page);
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Collected by branch" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Overdue members by days" })).toBeVisible();
  for (const [format, extension] of [["Excel", "xlsx"], ["PDF", "pdf"]]) {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: new RegExp(`^${format}`) }).click();
    expect((await download).suggestedFilename()).toMatch(new RegExp(`\.${extension}$`));
  }
});

test("signing out asks first, then really signs out", async ({ page, isMobile }) => {
  await signIn(page);
  // Desktop: the sidebar opens on hover and shows Sign Out. Phone: it's in the menu.
  const openSignOut = async () => {
    const signOut = page.getByRole("button", { name: "Sign Out" }).filter({ visible: true }).first();
    // The phone menu stays open after "Stay Signed In", so only open it when it's closed.
    if (isMobile && !(await signOut.isVisible())) await page.getByRole("button", { name: "Open menu" }).click();
    else if (!isMobile) await page.locator("aside.side-panel").hover();
    await signOut.click();
  };
  const confirm = page.getByRole("alertdialog", { name: "Sign out of your session?" });

  await openSignOut();
  await confirm.getByRole("button", { name: "Stay Signed In" }).click();
  await expect(confirm).toBeHidden();
  await expect(page).not.toHaveURL(/\/login/);

  await openSignOut();
  await confirm.getByRole("button", { name: "Sign Out" }).click();
  await expect(page).toHaveURL(/\/login/);
  // An old link doesn't get back in.
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem("token"))).toBeNull();
});
