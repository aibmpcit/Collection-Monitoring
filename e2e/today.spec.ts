import { createAccount, seedBranch } from "./data";
import { expect, signIn, test } from "./helpers";

// The field flow: a collector opens Today, records visits from the list and sees the day add up.

test("a collector records a payment and visits from Today, and the day adds up", async ({ page, request }) => {
  const { tag, token, branch } = await seedBranch(request);
  const account = await createAccount(request, token, branch.id, "staff", tag);
  await signIn(page, account);
  await expect(page).toHaveURL(/\/today$/);
  await page.getByPlaceholder("Search loan records").fill(tag);

  // By member name, not by how overdue: Ana (45 days), Ben (120), Cora (10).
  const names = page.getByRole("region", { name: "Accounts" }).locator("article").getByText(new RegExp(`^(Ana Garcia|Ben Reyes|Cora Santos) ${tag}$`));
  await expect(names).toHaveText([`Ana Garcia ${tag}`, `Ben Reyes ${tag}`, `Cora Santos ${tag}`]);
  const today = page.getByRole("region", { name: "Today so far" });
  await expect(today).toContainText("₱0.00");

  // 1. Paid: every payment detail is required before it saves.
  await page.getByRole("button", { name: `Record visit for Ben Reyes ${tag}` }).click();
  const sheet = page.getByRole("dialog", { name: "Record visit" });
  await expect(sheet.getByRole("button", { name: "Save visit" })).toBeDisabled();
  await sheet.getByRole("button", { name: "Paid" }).click();
  await sheet.getByRole("button", { name: "Save payment" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Enter a valid payment amount.");
  await sheet.getByLabel("Amount").fill("1500");
  await sheet.getByRole("button", { name: "Save payment" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Enter the OR number.");
  await sheet.getByLabel("OR Number").fill(`OR-${tag}`);
  await sheet.getByRole("button", { name: "Save payment" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Choose the payment type.");
  await sheet.getByText("Partially Paid", { exact: true }).click();
  await sheet.getByRole("button", { name: "Save payment" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Add a photo or an attachment as proof of payment.");
  await sheet.getByLabel("Attach File").setInputFiles({ name: "receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 receipt") });
  await sheet.getByRole("button", { name: "Save payment" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(`Payment saved · Ben Reyes ${tag}`)).toBeVisible();
  await expect(page.getByText("Paid ₱1,500.00 today")).toBeVisible();
  await expect(today).toContainText("₱1,500.00");

  // 2. Not home: nothing else is required.
  await page.getByRole("button", { name: `Record visit for Ana Garcia ${tag}` }).click();
  await sheet.getByRole("button", { name: "Not home" }).click();
  await sheet.getByRole("button", { name: "Save visit" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(`Visit saved · Ana Garcia ${tag}`)).toBeVisible();

  // 3. Promised to pay: needs a note saying when.
  await page.getByRole("button", { name: `Record visit for Cora Santos ${tag}` }).click();
  await sheet.getByRole("button", { name: "Promised to pay" }).click();
  await sheet.getByRole("button", { name: "Save visit" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Write when they promised to pay.");
  await sheet.getByLabel("Note").fill("Friday after payday");
  await sheet.getByRole("button", { name: "Save visit" }).click();
  await expect(sheet).toBeHidden();

  // The day adds up: one payment, three members visited, every row ticked.
  await expect(today).toContainText("₱1,500.00");
  await expect(today).toContainText("3");
  await expect(page.getByRole("region", { name: "Accounts" }).getByText(/ today$/)).toHaveCount(3);

  // Collection History lists all three.
  await page.goto("/collector-history");
  await expect(page.getByRole("region", { name: "Collection activity" }).getByRole("button")).toHaveCount(3);
  await expect(page.getByText(`OR-${tag}`).filter({ visible: true }).first()).toBeVisible();
  // Opening an activity shows its note.
  await page.getByText(`Cora Santos ${tag}`).filter({ visible: true }).first().click();
  await expect(page.getByRole("dialog").getByText("Friday after payday")).toBeVisible();
});

test("Record visit can be closed without saving anything", async ({ page, request }) => {
  const { tag, token, branch } = await seedBranch(request);
  const account = await createAccount(request, token, branch.id, "las", tag);
  await signIn(page, account);
  await page.getByPlaceholder("Search loan records").fill(tag);
  await page.getByRole("button", { name: `Record visit for Ben Reyes ${tag}` }).click();
  const sheet = page.getByRole("dialog", { name: "Record visit" });
  await sheet.getByRole("button", { name: "Not home" }).click();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("region", { name: "Today so far" })).toContainText("₱0.00");
  await expect(page.getByRole("region", { name: "Accounts" }).getByText(/ today$/)).toHaveCount(0);
});
